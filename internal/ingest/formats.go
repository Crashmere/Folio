package ingest

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/transform"
)

const (
	maxTxtChapterRunes = 12000
)

var (
	reZhChapter = regexp.MustCompile(`^第\s*[0-9０-９零〇一二两三四五六七八九十百千万]+\s*[章节回集](?:$|[\s·•・\-—:：])`)
	reEnChapter = regexp.MustCompile(`(?i)^chapter\s+(?:\d+|[ivxlcdm]+)\b`)
	reMdHeading = regexp.MustCompile(`^ {0,3}(#{1,6})[ \t]+(.+)$`)
	reMdFence   = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})(.*)$")
)

func parseTextFile(filePath, format, fallbackTitle string) (*BookData, error) {
	raw, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return nil, fmt.Errorf("empty text file")
	}
	if bytes.IndexByte(raw, 0) >= 0 {
		return nil, fmt.Errorf("binary null bytes found in text file")
	}
	// Strip UTF-8 BOM
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})

	var text string
	if utf8.Valid(raw) {
		text = string(raw)
	} else {
		decoded, err := io.ReadAll(transform.NewReader(bytes.NewReader(raw), simplifiedchinese.GB18030.NewDecoder()))
		if err != nil {
			return nil, fmt.Errorf("unable to decode text as UTF-8 or GB18030: %w", err)
		}
		text = string(decoded)
	}

	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	if strings.TrimSpace(text) == "" {
		return nil, fmt.Errorf("text file has no readable content")
	}

	lines := strings.Split(text, "\n")

	// For Markdown, use `#` as volume level only when the file has both multiple `#` and `##` headings.
	mdHasNestedLevels := false
	if format == "md" {
		h1Count, h2PlusCount := 0, 0
		scanFence := ""
		for _, rawLine := range lines {
			if m := reMdFence.FindStringSubmatch(rawLine); len(m) == 3 {
				if scanFence == "" {
					scanFence = m[1]
				} else if m[1][0] == scanFence[0] && len(m[1]) >= len(scanFence) && strings.TrimSpace(m[2]) == "" {
					scanFence = ""
				}
				continue
			}
			if scanFence != "" {
				continue
			}
			if m := reMdHeading.FindStringSubmatch(rawLine); len(m) == 3 {
				if len(m[1]) == 1 {
					h1Count++
				} else {
					h2PlusCount++
				}
			}
		}
		mdHasNestedLevels = h1Count >= 2 && h2PlusCount >= 2
	}

	var chapters []ChapterData
	var toc []TocItem
	var currentTitle string
	var currentParas []string
	currentRunes := 0
	inVolume := false
	var fence string

	flush := func() {
		if currentTitle == "" && len(currentParas) == 0 {
			return
		}
		idx := len(chapters)
		t := currentTitle
		if t == "" {
			if idx == 0 {
				t = fallbackTitle
			} else {
				t = fmt.Sprintf("第 %d 节", idx+1)
			}
		}
		chapters = append(chapters, ChapterData{
			Index:   idx,
			Title:   t,
			Content: strings.Join(currentParas, "\n"),
		})
		depth := 0
		if inVolume {
			depth = 1
		}
		toc = append(toc, TocItem{
			Index: idx,
			Title: t,
			Depth: depth,
		})
		currentTitle = ""
		currentParas = nil
		currentRunes = 0
	}

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if format == "md" {
			if m := reMdFence.FindStringSubmatch(rawLine); len(m) == 3 {
				if fence == "" {
					fence = m[1]
				} else if m[1][0] == fence[0] && len(m[1]) >= len(fence) && strings.TrimSpace(m[2]) == "" {
					fence = ""
				}
				currentParas = append(currentParas, line)
				currentRunes += utf8.RuneCountInString(line)
				continue
			}
		}

		heading := ""
		isVol := false
		if fence == "" && utf8.RuneCountInString(line) <= 100 {
			if format == "md" {
				if m := reMdHeading.FindStringSubmatch(rawLine); len(m) == 3 {
					heading = strings.TrimSpace(strings.TrimRight(m[2], "# \t"))
					if mdHasNestedLevels && len(m[1]) == 1 {
						isVol = true
					} else if IsVolumeHeading(heading) {
						isVol = true
					}
				}
			}
			if heading == "" {
				if IsVolumeHeading(line) {
					heading = line
					isVol = true
				} else if reZhChapter.MatchString(line) || reEnChapter.MatchString(line) {
					heading = line
				}
			}
		}

		if heading != "" {
			flush()
			if isVol {
				toc = append(toc, TocItem{
					Index: -1,
					Title: heading,
					Depth: 0,
				})
				inVolume = true
			} else {
				currentTitle = heading
			}
			continue
		}

		lr := utf8.RuneCountInString(line)
		if currentRunes > 0 && currentRunes+lr > maxTxtChapterRunes {
			flush()
		}
		currentParas = append(currentParas, line)
		currentRunes += lr
	}
	flush()

	// If a text file contained only volume headings and zero body chapters, fallback gracefully
	if len(chapters) == 0 {
		chapters = append(chapters, ChapterData{
			Index:   0,
			Title:   fallbackTitle,
			Content: strings.TrimSpace(text),
		})
		toc = []TocItem{{Index: 0, Title: fallbackTitle, Depth: 0}}
	}

	wordsBySpine := make(map[int]int, len(chapters))
	for _, ch := range chapters {
		wordsBySpine[ch.Index] = CountWords(ch.Content)
	}
	enrichedTOC, volCount, chapCount := EnrichTOC(toc, wordsBySpine, nil)

	return &BookData{
		Title:        fallbackTitle,
		Author:       "未知作者",
		Language:     "zh-CN",
		WordCount:    CountWords(text),
		VolumeCount:  volCount,
		ChapterCount: chapCount,
		TOC:          enrichedTOC,
		Chapters:     chapters,
		CoverPalette: DefaultPalette(fallbackTitle),
	}, nil
}

var (
	rePDFPages  = regexp.MustCompile(`/Type\s*/Page\b`)
	rePDFTitle  = regexp.MustCompile(`/Title\s*\(([^()\\]{1,200})\)`)
	rePDFAuthor = regexp.MustCompile(`/Author\s*\(([^()\\]{1,200})\)`)
)

func parsePDF(filePath, fallbackTitle string) (*BookData, error) {
	out := &BookData{
		Title:        fallbackTitle,
		Author:       "未知作者",
		CoverPalette: DefaultPalette(fallbackTitle),
	}

	// Best-effort scan of header/tail for page count and metadata without loading giant PDFs fully.
	if st, err := os.Stat(filePath); err == nil && st.Size() <= 40<<20 {
		if raw, err := os.ReadFile(filePath); err == nil {
			pages := len(rePDFPages.FindAllIndex(raw, -1))
			if pages > 0 {
				out.PageCount = pages
			}
			if m := rePDFTitle.FindSubmatch(raw); len(m) == 2 && utf8.Valid(m[1]) {
				if t := strings.TrimSpace(string(m[1])); t != "" {
					out.Title = t
				}
			}
			if m := rePDFAuthor.FindSubmatch(raw); len(m) == 2 && utf8.Valid(m[1]) {
				if a := strings.TrimSpace(string(m[1])); a != "" {
					out.Author = a
				}
			}
		}
	}

	// Optional first-page JPEG cover via pdftoppm if installed on host.
	if pdftoppm, err := exec.LookPath("pdftoppm"); err == nil {
		if tmpDir, err := os.MkdirTemp("", "folio-pdfcover-*"); err == nil {
			defer os.RemoveAll(tmpDir)
			prefix := filepath.Join(tmpDir, "page")
			cmd := exec.Command(pdftoppm, "-jpeg", "-f", "1", "-l", "1", "-singlefile", "-scale-to", "900", filePath, prefix)
			if err := cmd.Run(); err == nil {
				if raw, err := os.ReadFile(prefix + ".jpg"); err == nil {
					if jpg, pal, err := NormalizeCoverJPEG(raw, 900); err == nil {
						out.CoverJPEG = jpg
						out.CoverPalette = pal
					}
				}
			}
		}
	}
	return out, nil
}

// parseMOBI parses standard PalmDOC / MOBI / AZW3 PDB headers and EXTH metadata records.
func parseMOBI(filePath, fallbackTitle string) (*BookData, error) {
	out := &BookData{
		Title:        fallbackTitle,
		Author:       "未知作者",
		CoverPalette: DefaultPalette(fallbackTitle),
	}
	f, err := os.Open(filePath)
	if err != nil {
		return out, err
	}
	defer f.Close()

	header := make([]byte, 86)
	if _, err := io.ReadFull(f, header); err != nil {
		return out, nil
	}
	// PDB database name is first 32 bytes
	pdbName := strings.TrimRight(string(header[:32]), "\x00 ")
	if pdbName != "" && utf8.ValidString(pdbName) {
		out.Title = strings.ReplaceAll(pdbName, "_", " ")
	}
	numRecords := int(binary.BigEndian.Uint16(header[76:78]))
	if numRecords < 1 || numRecords > 65535 {
		return out, nil
	}
	recTable := make([]byte, numRecords*8)
	if _, err := io.ReadFull(f, recTable); err != nil {
		return out, nil
	}
	rec0Off := int64(binary.BigEndian.Uint32(recTable[0:4]))
	rec0End := rec0Off + 65536
	if numRecords > 1 {
		nextOff := int64(binary.BigEndian.Uint32(recTable[8:12]))
		if nextOff > rec0Off && nextOff-rec0Off < 4<<20 {
			rec0End = nextOff
		}
	}
	rec0 := make([]byte, rec0End-rec0Off)
	if _, err := f.ReadAt(rec0, rec0Off); err != nil && err != io.EOF {
		return out, nil
	}
	if len(rec0) < 132 || string(rec0[16:20]) != "MOBI" {
		return out, nil
	}
	mobiHeaderLen := int(binary.BigEndian.Uint32(rec0[20:24]))
	fullNameOff := int(binary.BigEndian.Uint32(rec0[84:88]))
	fullNameLen := int(binary.BigEndian.Uint32(rec0[88:92]))
	if fullNameOff > 0 && fullNameLen > 0 && fullNameOff+fullNameLen <= len(rec0) {
		if t := strings.TrimSpace(string(rec0[fullNameOff : fullNameOff+fullNameLen])); t != "" && utf8.ValidString(t) {
			out.Title = t
		}
	}
	exthFlags := binary.BigEndian.Uint32(rec0[128:132])
	exthStart := 16 + mobiHeaderLen
	if exthFlags&0x40 != 0 && exthStart+12 <= len(rec0) && string(rec0[exthStart:exthStart+4]) == "EXTH" {
		recCount := int(binary.BigEndian.Uint32(rec0[exthStart+8 : exthStart+12]))
		pos := exthStart + 12
		var coverOffset int = -1
		var firstImageIdx int = -1
		if len(rec0) >= 112 {
			firstImageIdx = int(binary.BigEndian.Uint32(rec0[108:112]))
		}
		var authors []string
		for i := 0; i < recCount && pos+8 <= len(rec0); i++ {
			recType := binary.BigEndian.Uint32(rec0[pos : pos+4])
			recLen := int(binary.BigEndian.Uint32(rec0[pos+4 : pos+8]))
			if recLen < 8 || pos+recLen > len(rec0) {
				break
			}
			val := rec0[pos+8 : pos+recLen]
			pos += recLen
			switch recType {
			case 100: // author
				if s := strings.TrimSpace(string(val)); s != "" && utf8.ValidString(s) {
					authors = append(authors, s)
				}
			case 101: // publisher
				if s := strings.TrimSpace(string(val)); s != "" && utf8.ValidString(s) {
					out.Publisher = s
				}
			case 103: // description
				if s := strings.TrimSpace(string(val)); s != "" && utf8.ValidString(s) {
					out.Description = stripHTMLDescription(s)
				}
			case 105: // subject
				if s := strings.TrimSpace(string(val)); s != "" && utf8.ValidString(s) {
					out.Tags = append(out.Tags, s)
				}
			case 106: // published date
				if s := strings.TrimSpace(string(val)); s != "" && utf8.ValidString(s) {
					out.PublishedDate = normalizeDate(s)
				}
			case 201: // cover offset
				if len(val) == 4 {
					coverOffset = int(binary.BigEndian.Uint32(val))
				}
			case 503: // updated title
				if s := strings.TrimSpace(string(val)); s != "" && utf8.ValidString(s) {
					out.Title = s
				}
			}
		}
		if len(authors) > 0 {
			out.Author = strings.Join(authors, " · ")
		}
		if firstImageIdx >= 0 && coverOffset >= 0 {
			imgRec := firstImageIdx + coverOffset
			if imgRec > 0 && imgRec < numRecords {
				startOff := int64(binary.BigEndian.Uint32(recTable[imgRec*8 : imgRec*8+4]))
				var endOff int64
				if imgRec+1 < numRecords {
					endOff = int64(binary.BigEndian.Uint32(recTable[(imgRec+1)*8 : (imgRec+1)*8+4]))
				} else if st, err := f.Stat(); err == nil {
					endOff = st.Size()
				}
				if endOff > startOff && endOff-startOff <= 16<<20 {
					imgBytes := make([]byte, endOff-startOff)
					if _, err := f.ReadAt(imgBytes, startOff); err == nil {
						if jpg, pal, err := NormalizeCoverJPEG(imgBytes, 900); err == nil {
							out.CoverJPEG = jpg
							out.CoverPalette = pal
						}
					}
				}
			}
		}
	}
	return out, nil
}
