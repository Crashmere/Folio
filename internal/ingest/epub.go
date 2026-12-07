package ingest

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"html"
	"io"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

type manifestItem struct {
	ID         string
	Href       string
	MediaType  string
	Properties string
}

type opfMeta struct {
	Title         string
	Creators      []creatorEntry
	Publishers    []string
	Date          string
	Language      string
	Description   string
	Subjects      []string
	Series        string
	SeriesIndex   *float64
	CoverMetaID   string
	CoverGuideRef string
	Manifest      map[string]manifestItem
	SpineIDs      []string
	SpineLinear   map[string]string
	TocNCXID      string
}

type creatorEntry struct {
	ID   string
	Name string
	Role string
}

func parseEPUB(filePath string) (*BookData, error) {
	zr, err := zip.OpenReader(filePath)
	if err != nil {
		return nil, err
	}
	defer zr.Close()

	files := make(map[string]*zip.File, len(zr.File))
	filesLower := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		clean := strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, "\\", "/")), "/")
		files[clean] = f
		filesLower[strings.ToLower(clean)] = f
	}
	readZipFile := func(target string, maxBytes int64) ([]byte, error) {
		clean := strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(target, "\\", "/")), "/")
		f := files[clean]
		if f == nil {
			if unesc, err := url.PathUnescape(clean); err == nil {
				f = files[unesc]
				if f == nil {
					f = filesLower[strings.ToLower(unesc)]
				}
			}
		}
		if f == nil {
			f = filesLower[strings.ToLower(clean)]
		}
		if f == nil {
			return nil, fmt.Errorf("missing archive entry: %s", target)
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		if maxBytes > 0 {
			return io.ReadAll(io.LimitReader(rc, maxBytes))
		}
		return io.ReadAll(rc)
	}

	// 1. Locate OPF path via META-INF/container.xml
	opfPath := ""
	if containerBytes, err := readZipFile("META-INF/container.xml", 256<<10); err == nil {
		opfPath = findContainerRootfile(containerBytes)
	}
	if opfPath == "" {
		for name := range files {
			if strings.HasSuffix(strings.ToLower(name), ".opf") {
				opfPath = name
				break
			}
		}
	}
	if opfPath == "" {
		return nil, fmt.Errorf("OPF package document not found")
	}

	opfBytes, err := readZipFile(opfPath, 8<<20)
	if err != nil {
		return nil, err
	}
	opfDir := path.Dir(opfPath)
	if opfDir == "." {
		opfDir = ""
	}
	resolveRel := func(baseDir, href string) string {
		href = strings.TrimSpace(href)
		if idx := strings.IndexByte(href, '#'); idx >= 0 {
			href = href[:idx]
		}
		if unesc, err := url.PathUnescape(href); err == nil {
			href = unesc
		}
		if baseDir == "" {
			return strings.TrimPrefix(path.Clean("/"+href), "/")
		}
		return strings.TrimPrefix(path.Clean("/"+path.Join(baseDir, href)), "/")
	}

	meta := parseOPF(opfBytes)

	out := &BookData{
		Title:         cleanMetaLine(meta.Title),
		Author:        formatAuthors(meta.Creators),
		Series:        cleanMetaLine(meta.Series),
		SeriesIndex:   meta.SeriesIndex,
		Publisher:     cleanMetaLine(firstNonEmpty(meta.Publishers)),
		PublishedDate: normalizeDate(meta.Date),
		Language:      cleanMetaLine(meta.Language),
		Description:   stripHTMLDescription(meta.Description),
		Tags:          meta.Subjects,
	}

	// 2. Build spine map for TOC index resolution
	spineIndexByPath := make(map[string]int, len(meta.SpineIDs))
	spinePaths := make([]string, 0, len(meta.SpineIDs))
	for i, idref := range meta.SpineIDs {
		item, ok := meta.Manifest[idref]
		if !ok {
			continue
		}
		resolved := resolveRel(opfDir, item.Href)
		spineIndexByPath[resolved] = i
		spineIndexByPath[strings.ToLower(resolved)] = i
		spinePaths = append(spinePaths, resolved)
	}

	// 3. Extract cover image
	coverPath := findEPUBCoverPath(meta, opfDir, resolveRel, readZipFile)
	if coverPath != "" {
		if rawImg, err := readZipFile(coverPath, 24<<20); err == nil && len(rawImg) > 0 {
			if jpg, pal, err := NormalizeCoverJPEG(rawImg, 900); err == nil {
				out.CoverJPEG = jpg
				out.CoverPalette = pal
			}
		}
	}

	// 4. Extract TOC (EPUB 3 nav preferred, fallback to NCX)
	var toc []TocItem
	for _, item := range meta.Manifest {
		if hasToken(item.Properties, "nav") {
			navPath := resolveRel(opfDir, item.Href)
			if navBytes, err := readZipFile(navPath, 4<<20); err == nil {
				toc = parseNavTOC(navBytes, path.Dir(navPath), spineIndexByPath, resolveRel)
			}
			break
		}
	}
	if len(toc) == 0 {
		var ncxItem manifestItem
		var foundNCX bool
		if meta.TocNCXID != "" {
			ncxItem, foundNCX = meta.Manifest[meta.TocNCXID]
		}
		if !foundNCX {
			for _, item := range meta.Manifest {
				if strings.Contains(strings.ToLower(item.MediaType), "dtbncx") || strings.HasSuffix(strings.ToLower(item.Href), ".ncx") {
					ncxItem = item
					foundNCX = true
					break
				}
			}
		}
		if foundNCX {
			ncxPath := resolveRel(opfDir, ncxItem.Href)
			if ncxBytes, err := readZipFile(ncxPath, 4<<20); err == nil {
				toc = parseNCXTOC(ncxBytes, path.Dir(ncxPath), spineIndexByPath, resolveRel)
			}
		}
	}
	backfillMissingTOCIndices(toc)

	// Build best title lookup by spine index from TOC, preferring leaf chapter titles over volume wrappers
	titleBySpine := map[int]string{}
	for i, item := range toc {
		if item.Title == "" || item.Index < 0 {
			continue
		}
		isParent := i+1 < len(toc) && toc[i+1].Depth > item.Depth
		if !isParent {
			if _, exists := titleBySpine[item.Index]; !exists {
				titleBySpine[item.Index] = item.Title
			}
		}
	}
	for _, item := range toc {
		if item.Title == "" || item.Index < 0 {
			continue
		}
		if _, exists := titleBySpine[item.Index]; !exists {
			titleBySpine[item.Index] = item.Title
		}
	}

	// 5. Extract chapter text & word count across spine
	totalWords := 0
	wordsBySpine := make(map[int]int, len(spinePaths))
	chapters := make([]ChapterData, 0, len(spinePaths))
	for i, spPath := range spinePaths {
		docBytes, err := readZipFile(spPath, 8<<20)
		if err != nil {
			continue
		}
		docTitle, plainText := extractXHTMLText(docBytes)
		if plainText == "" {
			continue
		}
		wc := CountWords(plainText)
		wordsBySpine[i] = wc
		totalWords += wc
		chTitle := titleBySpine[i]
		if chTitle == "" {
			chTitle = docTitle
		}
		if chTitle == "" {
			chTitle = fmt.Sprintf("第 %d 节", i+1)
		}
		chapters = append(chapters, ChapterData{
			Index:   i,
			Title:   chTitle,
			Content: plainText,
		})
	}
	out.Chapters = chapters
	out.WordCount = totalWords
	if len(toc) == 0 && len(chapters) > 0 {
		fallbackTOC := make([]TocItem, 0, len(chapters))
		for _, ch := range chapters {
			fallbackTOC = append(fallbackTOC, TocItem{Index: ch.Index, Title: ch.Title, Depth: 0})
		}
		toc = fallbackTOC
	}

	// Resolve canonical archive entry path for volume opener poster/cover images
	findZipEntryCanon := func(target string) string {
		clean := strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(target, "\\", "/")), "/")
		if f := files[clean]; f != nil {
			return strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, "\\", "/")), "/")
		}
		if unesc, err := url.PathUnescape(clean); err == nil {
			if f := files[unesc]; f != nil {
				return strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, "\\", "/")), "/")
			}
			if f := filesLower[strings.ToLower(unesc)]; f != nil {
				return strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, "\\", "/")), "/")
			}
		}
		if f := filesLower[strings.ToLower(clean)]; f != nil {
			return strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(f.Name, "\\", "/")), "/")
		}
		return ""
	}
	volumeCoverFn := func(item TocItem, firstChildSpine int) string {
		if item.Index < 0 || item.Index == firstChildSpine || item.Index >= len(spinePaths) {
			return ""
		}
		openerPath := spinePaths[item.Index]
		raw, err := readZipFile(openerPath, 256<<10)
		if err != nil || len(raw) == 0 {
			return ""
		}
		imgSrc := findVolumePosterImgSrc(raw)
		if imgSrc == "" {
			return ""
		}
		resolved := resolveRel(path.Dir(openerPath), imgSrc)
		return findZipEntryCanon(resolved)
	}

	enrichedTOC, volCount, chapCount := EnrichTOC(toc, wordsBySpine, volumeCoverFn)
	out.TOC = enrichedTOC
	out.VolumeCount = volCount
	out.ChapterCount = chapCount
	return out, nil
}

func findContainerRootfile(data []byte) string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		if se, ok := tok.(xml.StartElement); ok && strings.EqualFold(se.Name.Local, "rootfile") {
			for _, a := range se.Attr {
				if strings.EqualFold(a.Name.Local, "full-path") && strings.TrimSpace(a.Value) != "" {
					return strings.TrimSpace(a.Value)
				}
			}
		}
	}
	return ""
}

func parseOPF(data []byte) opfMeta {
	m := opfMeta{
		Manifest:    map[string]manifestItem{},
		SpineLinear: map[string]string{},
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false

	// Track EPUB 3 refines
	collections := map[string]string{}     // id -> name
	collectionTypes := map[string]string{} // id -> type
	groupPositions := map[string]string{}  // id -> pos
	creatorRoles := map[string]string{}    // id -> role
	var unnamedCollection string
	var unnamedPosition string
	var calibreSeries string
	var calibreIndex string

	inMetadata := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := strings.ToLower(t.Name.Local)
			switch local {
			case "metadata":
				inMetadata = true
			case "title":
				if inMetadata && m.Title == "" {
					m.Title = readElementText(dec)
				}
			case "creator":
				if inMetadata {
					id := attrVal(t.Attr, "id")
					role := attrVal(t.Attr, "role")
					name := strings.TrimSpace(readElementText(dec))
					if name != "" {
						m.Creators = append(m.Creators, creatorEntry{ID: id, Name: name, Role: role})
					}
				}
			case "publisher":
				if inMetadata {
					if v := strings.TrimSpace(readElementText(dec)); v != "" {
						m.Publishers = append(m.Publishers, v)
					}
				}
			case "date":
				if inMetadata && m.Date == "" {
					m.Date = strings.TrimSpace(readElementText(dec))
				}
			case "language":
				if inMetadata && m.Language == "" {
					m.Language = strings.TrimSpace(readElementText(dec))
				}
			case "description":
				if inMetadata && m.Description == "" {
					m.Description = strings.TrimSpace(readElementText(dec))
				}
			case "subject":
				if inMetadata {
					if v := strings.TrimSpace(readElementText(dec)); v != "" {
						m.Subjects = append(m.Subjects, v)
					}
				}
			case "meta":
				if !inMetadata {
					continue
				}
				nameAttr := strings.ToLower(attrVal(t.Attr, "name"))
				contentAttr := strings.TrimSpace(attrVal(t.Attr, "content"))
				propAttr := strings.ToLower(attrVal(t.Attr, "property"))
				refinesAttr := strings.TrimPrefix(strings.TrimSpace(attrVal(t.Attr, "refines")), "#")
				idAttr := strings.TrimSpace(attrVal(t.Attr, "id"))
				textVal := strings.TrimSpace(readElementText(dec))

				if nameAttr == "cover" && contentAttr != "" && m.CoverMetaID == "" {
					m.CoverMetaID = contentAttr
				}
				if nameAttr == "calibre:series" && contentAttr != "" {
					calibreSeries = contentAttr
				}
				if nameAttr == "calibre:series_index" && contentAttr != "" {
					calibreIndex = contentAttr
				}
				switch propAttr {
				case "belongs-to-collection":
					if textVal != "" {
						if idAttr != "" {
							collections[idAttr] = textVal
						} else if unnamedCollection == "" {
							unnamedCollection = textVal
						}
					}
				case "collection-type":
					if refinesAttr != "" && textVal != "" {
						collectionTypes[refinesAttr] = strings.ToLower(textVal)
					}
				case "group-position":
					if textVal != "" {
						if refinesAttr != "" {
							groupPositions[refinesAttr] = textVal
						} else if unnamedPosition == "" {
							unnamedPosition = textVal
						}
					}
				case "role":
					if refinesAttr != "" && textVal != "" {
						creatorRoles[refinesAttr] = strings.ToLower(textVal)
					}
				}
			case "item":
				id := attrVal(t.Attr, "id")
				if id != "" {
					m.Manifest[id] = manifestItem{
						ID:         id,
						Href:       attrVal(t.Attr, "href"),
						MediaType:  attrVal(t.Attr, "media-type"),
						Properties: attrVal(t.Attr, "properties"),
					}
				}
			case "spine":
				if toc := attrVal(t.Attr, "toc"); toc != "" {
					m.TocNCXID = toc
				}
			case "itemref":
				if idref := attrVal(t.Attr, "idref"); idref != "" {
					m.SpineIDs = append(m.SpineIDs, idref)
					m.SpineLinear[idref] = strings.ToLower(attrVal(t.Attr, "linear"))
				}
			case "reference":
				if strings.EqualFold(attrVal(t.Attr, "type"), "cover") && m.CoverGuideRef == "" {
					m.CoverGuideRef = attrVal(t.Attr, "href")
				}
			}
		case xml.EndElement:
			if strings.EqualFold(t.Name.Local, "metadata") {
				inMetadata = false
			}
		}
	}

	// Merge creator roles from refines
	for i := range m.Creators {
		if m.Creators[i].Role == "" && m.Creators[i].ID != "" {
			m.Creators[i].Role = creatorRoles[m.Creators[i].ID]
		}
	}

	// Resolve series (prefer EPUB 3 belongs-to-collection, fallback to calibre:series)
	chosenID := ""
	for id, name := range collections {
		if name == "" {
			continue
		}
		if chosenID == "" || collectionTypes[id] == "series" {
			chosenID = id
			if collectionTypes[id] == "series" {
				break
			}
		}
	}
	if chosenID != "" {
		m.Series = collections[chosenID]
		if posStr := groupPositions[chosenID]; posStr != "" {
			if v, err := strconv.ParseFloat(posStr, 64); err == nil {
				m.SeriesIndex = &v
			}
		}
	} else if unnamedCollection != "" {
		m.Series = unnamedCollection
		if unnamedPosition != "" {
			if v, err := strconv.ParseFloat(unnamedPosition, 64); err == nil {
				m.SeriesIndex = &v
			}
		}
	}
	if m.Series == "" && calibreSeries != "" {
		m.Series = calibreSeries
	}
	if m.SeriesIndex == nil && calibreIndex != "" {
		if v, err := strconv.ParseFloat(calibreIndex, 64); err == nil {
			m.SeriesIndex = &v
		}
	}
	return m
}

func findEPUBCoverPath(
	meta opfMeta,
	opfDir string,
	resolveRel func(baseDir, href string) string,
	readZipFile func(target string, maxBytes int64) ([]byte, error),
) string {
	// 1. EPUB 3 properties="cover-image"
	for _, item := range meta.Manifest {
		if hasToken(item.Properties, "cover-image") && strings.HasPrefix(strings.ToLower(item.MediaType), "image/") {
			return resolveRel(opfDir, item.Href)
		}
	}
	// 2. OPF <meta name="cover" content="id">
	if meta.CoverMetaID != "" {
		if item, ok := meta.Manifest[meta.CoverMetaID]; ok && strings.HasPrefix(strings.ToLower(item.MediaType), "image/") {
			return resolveRel(opfDir, item.Href)
		}
		// Some Calibre files put href directly in content
		if strings.Contains(meta.CoverMetaID, ".") {
			return resolveRel(opfDir, meta.CoverMetaID)
		}
	}
	// 3. Common IDs
	for _, id := range []string{"cover-image", "cover_image", "cover", "img-cover"} {
		if item, ok := meta.Manifest[id]; ok && strings.HasPrefix(strings.ToLower(item.MediaType), "image/") {
			return resolveRel(opfDir, item.Href)
		}
	}
	// 4. First image inside cover HTML page from guide or first spine item
	var htmlCandidate string
	if meta.CoverGuideRef != "" {
		htmlCandidate = resolveRel(opfDir, meta.CoverGuideRef)
	} else if len(meta.SpineIDs) > 0 {
		if item, ok := meta.Manifest[meta.SpineIDs[0]]; ok && strings.Contains(strings.ToLower(item.Href), "cover") {
			htmlCandidate = resolveRel(opfDir, item.Href)
		}
	}
	if htmlCandidate != "" {
		if raw, err := readZipFile(htmlCandidate, 512<<10); err == nil {
			if imgSrc := findFirstImageSrc(raw); imgSrc != "" {
				return resolveRel(path.Dir(htmlCandidate), imgSrc)
			}
		}
	}
	return ""
}

var reImgSrc = regexp.MustCompile(`(?i)(?:<img[^>]+src|<image[^>]+(?:xlink:)?href)\s*=\s*["']([^"']+)["']`)

func findFirstImageSrc(htmlBytes []byte) string {
	m := reImgSrc.FindSubmatch(htmlBytes)
	if len(m) >= 2 {
		return strings.TrimSpace(string(m[1]))
	}
	return ""
}

func findVolumePosterImgSrc(htmlBytes []byte) string {
	matches := reImgSrc.FindAllSubmatch(htmlBytes, 8)
	for _, m := range matches {
		if len(m) < 2 {
			continue
		}
		src := strings.TrimSpace(string(m[1]))
		if src == "" {
			continue
		}
		lower := strings.ToLower(src)
		if strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
			continue
		}
		ext := strings.ToLower(path.Ext(strings.Split(lower, "?")[0]))
		switch ext {
		case ".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif":
			return src
		}
	}
	return ""
}

func resolveSpineHref(baseDir, href string, spineIndex map[string]int, resolveRel func(baseDir, href string) string) int {
	if strings.TrimSpace(href) == "" {
		return -1
	}
	resolved := resolveRel(baseDir, href)
	if idx, ok := spineIndex[resolved]; ok {
		return idx
	}
	if idx, ok := spineIndex[strings.ToLower(resolved)]; ok {
		return idx
	}
	return -1
}

func parseNavTOC(
	data []byte,
	navDir string,
	spineIndex map[string]int,
	resolveRel func(baseDir, href string) string,
) []TocItem {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false

	inTocNav := false
	navDepth := 0
	olDepth := 0
	var liHasLabel []bool
	var items []TocItem

	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := strings.ToLower(t.Name.Local)
			if local == "nav" {
				if inTocNav {
					navDepth++
				} else {
					epType := strings.ToLower(attrVal(t.Attr, "type"))
					role := strings.ToLower(attrVal(t.Attr, "role"))
					if hasToken(epType, "toc") || hasToken(role, "doc-toc") {
						inTocNav = true
						navDepth = 1
						olDepth = 0
						liHasLabel = liHasLabel[:0]
					}
				}
			} else if inTocNav {
				switch local {
				case "ol":
					olDepth++
				case "li":
					liHasLabel = append(liHasLabel, false)
				case "a":
					href := strings.TrimSpace(attrVal(t.Attr, "href"))
					label := cleanMetaLine(readElementText(dec))
					if label != "" {
						idx := resolveSpineHref(navDir, href, spineIndex, resolveRel)
						d := olDepth - 1
						if d < 0 {
							d = 0
						}
						items = append(items, TocItem{
							Index: idx,
							Title: label,
							Href:  href,
							Depth: d,
						})
						if len(liHasLabel) > 0 {
							liHasLabel[len(liHasLabel)-1] = true
						}
					}
				case "span":
					// EPUB 3 allows non-clickable <li><span>Volume Title</span><ol>...</ol></li> group headers.
					if len(liHasLabel) > 0 && !liHasLabel[len(liHasLabel)-1] {
						label := cleanMetaLine(readElementText(dec))
						if label != "" {
							d := olDepth - 1
							if d < 0 {
								d = 0
							}
							items = append(items, TocItem{
								Index: -1,
								Title: label,
								Depth: d,
							})
							liHasLabel[len(liHasLabel)-1] = true
						}
					}
				}
			}
		case xml.EndElement:
			local := strings.ToLower(t.Name.Local)
			if inTocNav {
				switch local {
				case "ol":
					if olDepth > 0 {
						olDepth--
					}
				case "li":
					if len(liHasLabel) > 0 {
						liHasLabel = liHasLabel[:len(liHasLabel)-1]
					}
				case "nav":
					navDepth--
					if navDepth <= 0 {
						inTocNav = false
					}
				}
			}
		}
	}
	return items
}

func parseNCXTOC(
	data []byte,
	ncxDir string,
	spineIndex map[string]int,
	resolveRel func(baseDir, href string) string,
) []TocItem {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false

	type frame struct {
		label string
		src   string
		depth int
		saved bool
	}
	var stack []frame
	var items []TocItem
	inNavLabel := false

	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := strings.ToLower(t.Name.Local)
			switch local {
			case "navpoint":
				// Flush parent before pushing child so order is pre-order
				if len(stack) > 0 && !stack[len(stack)-1].saved && stack[len(stack)-1].label != "" {
					top := &stack[len(stack)-1]
					idx := resolveSpineHref(ncxDir, top.src, spineIndex, resolveRel)
					items = append(items, TocItem{Index: idx, Title: top.label, Href: top.src, Depth: top.depth})
					top.saved = true
				}
				stack = append(stack, frame{depth: len(stack)})
			case "navlabel":
				inNavLabel = true
			case "text":
				if inNavLabel && len(stack) > 0 {
					stack[len(stack)-1].label = cleanMetaLine(readElementText(dec))
				}
			case "content":
				if len(stack) > 0 {
					stack[len(stack)-1].src = strings.TrimSpace(attrVal(t.Attr, "src"))
				}
			}
		case xml.EndElement:
			local := strings.ToLower(t.Name.Local)
			switch local {
			case "navlabel":
				inNavLabel = false
			case "navpoint":
				if len(stack) > 0 {
					top := stack[len(stack)-1]
					if !top.saved && top.label != "" {
						idx := resolveSpineHref(ncxDir, top.src, spineIndex, resolveRel)
						items = append(items, TocItem{Index: idx, Title: top.label, Href: top.src, Depth: top.depth})
					}
					stack = stack[:len(stack)-1]
				}
			}
		}
	}
	return items
}

var (
	reScriptBlock = regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`)
	reStyleBlock  = regexp.MustCompile(`(?is)<style[^>]*>.*?</style>`)
	reHeadBlock   = regexp.MustCompile(`(?is)<head[^>]*>.*?</head>`)
	reSVGBlock    = regexp.MustCompile(`(?is)<svg[^>]*>.*?</svg>`)
	reTitleTag    = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reHeadingTag  = regexp.MustCompile(`(?is)<h[1-3][^>]*>(.*?)</h[1-3]>`)
	reBlockBreak  = regexp.MustCompile(`(?i)</?(?:p|div|br|li|tr|h[1-6]|blockquote|section|article|pre|dd|dt)[^>]*>`)
	reAnyTag      = regexp.MustCompile(`(?s)<[^>]+>`)
	reMultiSpaces = regexp.MustCompile(`[ \t\f\v]+`)
	reMultiNewln  = regexp.MustCompile(`\n{3,}`)
)

func extractXHTMLText(raw []byte) (string, string) {
	s := string(raw)
	title := ""
	if m := reHeadingTag.FindStringSubmatch(s); len(m) >= 2 {
		title = cleanMetaLine(html.UnescapeString(reAnyTag.ReplaceAllString(m[1], "")))
	}
	if title == "" {
		if m := reTitleTag.FindStringSubmatch(s); len(m) >= 2 {
			t := cleanMetaLine(html.UnescapeString(reAnyTag.ReplaceAllString(m[1], "")))
			if t != "未知" && t != "Unknown" && t != "Cover" {
				title = t
			}
		}
	}
	body := reScriptBlock.ReplaceAllString(s, " ")
	body = reStyleBlock.ReplaceAllString(body, " ")
	body = reHeadBlock.ReplaceAllString(body, " ")
	body = reSVGBlock.ReplaceAllString(body, " ")
	body = reBlockBreak.ReplaceAllString(body, "\n")
	body = reAnyTag.ReplaceAllString(body, "")
	body = html.UnescapeString(body)
	body = strings.ReplaceAll(body, "\r\n", "\n")
	body = strings.ReplaceAll(body, "\r", "\n")
	body = strings.ReplaceAll(body, "\u00a0", " ")
	lines := strings.Split(body, "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		l := strings.TrimSpace(reMultiSpaces.ReplaceAllString(line, " "))
		if l != "" {
			cleaned = append(cleaned, l)
		}
	}
	return title, strings.Join(cleaned, "\n")
}

func readElementText(dec *xml.Decoder) string {
	var b strings.Builder
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			b.Write(t)
		}
	}
	return b.String()
}

func attrVal(attrs []xml.Attr, local string) string {
	for _, a := range attrs {
		if strings.EqualFold(a.Name.Local, local) {
			return a.Value
		}
	}
	return ""
}

func hasToken(attr, token string) bool {
	for _, f := range strings.Fields(strings.ToLower(attr)) {
		if f == token {
			return true
		}
	}
	return false
}

func formatAuthors(creators []creatorEntry) string {
	var primary []string
	var fallback []string
	seen := map[string]bool{}
	for _, c := range creators {
		name := cleanMetaLine(c.Name)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		if c.Role == "" || c.Role == "aut" {
			primary = append(primary, name)
		} else {
			fallback = append(fallback, name)
		}
	}
	if len(primary) > 0 {
		return strings.Join(primary, " · ")
	}
	return strings.Join(fallback, " · ")
}

func firstNonEmpty(items []string) string {
	for _, s := range items {
		if strings.TrimSpace(s) != "" {
			return s
		}
	}
	return ""
}

func cleanMetaLine(s string) string {
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, "\u00a0", " ")
	return strings.TrimSpace(reMultiSpaces.ReplaceAllString(strings.ReplaceAll(strings.ReplaceAll(s, "\r", " "), "\n", " "), " "))
}

func normalizeDate(raw string) string {
	s := strings.TrimSpace(raw)
	if len(s) >= 10 && s[4] == '-' && s[7] == '-' {
		return s[:10]
	}
	if len(s) >= 4 {
		allDigit := true
		for i := 0; i < 4; i++ {
			if s[i] < '0' || s[i] > '9' {
				allDigit = false
				break
			}
		}
		if allDigit {
			return s[:4]
		}
	}
	return s
}

func stripHTMLDescription(raw string) string {
	s := strings.ReplaceAll(raw, "\r\n", "\n")
	s = reBlockBreak.ReplaceAllString(s, "\n")
	s = reAnyTag.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	s = strings.ReplaceAll(s, "\u00a0", " ")
	s = reMultiNewln.ReplaceAllString(s, "\n\n")
	return strings.TrimSpace(s)
}
