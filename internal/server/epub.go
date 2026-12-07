package server

import (
	"archive/zip"
	"bytes"
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync"
)

const (
	epubCacheMaxOpen     = 16
	epubMaxEntryRead     = 64 << 20 // 64 MiB safety cap per archive entry
	epubMaxInlineMeta    = 2 << 20  // 2 MiB max for OPF / NAV / NCX
	epubMaxInlineCSS     = 256 << 10
	epubMaxInlineCSSCnt  = 12
	epubMaxInlineChapter = 512 << 10
)

type epubManifestItem struct {
	ID         string
	Href       string
	MediaType  string
	Properties string
}

type epubOPFIndex struct {
	OPFPath       string
	NavPath       string
	NCXPath       string
	CSSPaths      []string
	SpinePaths    []string
	SpineLinear   []bool
	TextStartPath string
}

type cachedEPUB struct {
	sha        string
	zr         *zip.ReadCloser
	entries    map[string]uint64
	files      map[string]*zip.File
	filesLower map[string]*zip.File
	opf        epubOPFIndex
	encrypted  []string

	// LRU & refcount fields protected by epubArchiveCache.mu
	elem    *list.Element
	refs    int
	evicted bool
}

type epubArchiveCache struct {
	mu      sync.Mutex
	maxOpen int
	items   map[string]*cachedEPUB
	lru     *list.List
}

func newEPUBArchiveCache(maxOpen int) *epubArchiveCache {
	if maxOpen <= 0 {
		maxOpen = epubCacheMaxOpen
	}
	return &epubArchiveCache{
		maxOpen: maxOpen,
		items:   make(map[string]*cachedEPUB, maxOpen),
		lru:     list.New(),
	}
}

func (c *epubArchiveCache) Acquire(sha, filePath string) (*cachedEPUB, func(), error) {
	c.mu.Lock()
	if entry, ok := c.items[sha]; ok {
		c.lru.MoveToFront(entry.elem)
		entry.refs++
		c.mu.Unlock()
		return entry, func() { c.release(entry) }, nil
	}
	c.mu.Unlock()

	opened, err := openCachedEPUB(sha, filePath)
	if err != nil {
		return nil, nil, err
	}

	c.mu.Lock()
	if existing, ok := c.items[sha]; ok {
		c.lru.MoveToFront(existing.elem)
		existing.refs++
		c.mu.Unlock()
		_ = opened.zr.Close()
		return existing, func() { c.release(existing) }, nil
	}
	opened.refs = 1
	opened.elem = c.lru.PushFront(opened)
	c.items[sha] = opened

	var toClose []*zip.ReadCloser
	for c.lru.Len() > c.maxOpen {
		back := c.lru.Back()
		if back == nil {
			break
		}
		ev := back.Value.(*cachedEPUB)
		c.lru.Remove(back)
		delete(c.items, ev.sha)
		ev.evicted = true
		if ev.refs == 0 {
			toClose = append(toClose, ev.zr)
		}
	}
	c.mu.Unlock()

	for _, zr := range toClose {
		_ = zr.Close()
	}
	return opened, func() { c.release(opened) }, nil
}

func (c *epubArchiveCache) release(entry *cachedEPUB) {
	var closeMe *zip.ReadCloser
	c.mu.Lock()
	entry.refs--
	if entry.refs <= 0 && entry.evicted {
		closeMe = entry.zr
	}
	c.mu.Unlock()
	if closeMe != nil {
		_ = closeMe.Close()
	}
}

func normalizeArchiveEntryPath(raw string) (string, bool) {
	if raw == "" || strings.ContainsRune(raw, 0) {
		return "", false
	}
	s := strings.ReplaceAll(raw, "\\", "/")
	s = strings.TrimPrefix(s, "/")
	if s == "" {
		return "", false
	}
	for _, seg := range strings.Split(s, "/") {
		if seg == ".." {
			return "", false
		}
	}
	clean := strings.TrimPrefix(path.Clean("/"+s), "/")
	if clean == "" || clean == "." {
		return "", false
	}
	return clean, true
}

func openCachedEPUB(sha, filePath string) (*cachedEPUB, error) {
	zr, err := zip.OpenReader(filePath)
	if err != nil {
		return nil, err
	}
	ce := &cachedEPUB{
		sha:        sha,
		zr:         zr,
		entries:    make(map[string]uint64, len(zr.File)),
		files:      make(map[string]*zip.File, len(zr.File)),
		filesLower: make(map[string]*zip.File, len(zr.File)),
	}
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		clean, ok := normalizeArchiveEntryPath(f.Name)
		if !ok {
			continue
		}
		ce.entries[clean] = f.UncompressedSize64
		ce.files[clean] = f
		ce.filesLower[strings.ToLower(clean)] = f
		if unesc, err := url.PathUnescape(clean); err == nil && unesc != clean {
			if norm, ok := normalizeArchiveEntryPath(unesc); ok {
				if _, exists := ce.files[norm]; !exists {
					ce.entries[norm] = f.UncompressedSize64
					ce.files[norm] = f
					ce.filesLower[strings.ToLower(norm)] = f
				}
			}
		}
	}
	ce.opf = ce.indexOPF()
	ce.encrypted = ce.parseEncryptedURIs()
	return ce, nil
}

func (ce *cachedEPUB) lookup(raw string) (*zip.File, string) {
	clean, ok := normalizeArchiveEntryPath(raw)
	if !ok {
		return nil, ""
	}
	if f, ok := ce.files[clean]; ok {
		return f, clean
	}
	if unesc, err := url.PathUnescape(clean); err == nil && unesc != clean {
		if norm, ok := normalizeArchiveEntryPath(unesc); ok {
			if f, ok := ce.files[norm]; ok {
				return f, norm
			}
			if f, ok := ce.filesLower[strings.ToLower(norm)]; ok {
				if canon, ok := normalizeArchiveEntryPath(f.Name); ok {
					return f, canon
				}
				return f, norm
			}
		}
	}
	if f, ok := ce.filesLower[strings.ToLower(clean)]; ok {
		if canon, ok := normalizeArchiveEntryPath(f.Name); ok {
			return f, canon
		}
		return f, clean
	}
	return nil, ""
}

func (ce *cachedEPUB) readText(target string, maxBytes int64) (string, string, bool) {
	f, canon := ce.lookup(target)
	if f == nil {
		return "", "", false
	}
	if maxBytes > 0 && f.UncompressedSize64 > uint64(maxBytes) {
		return "", canon, false
	}
	rc, err := f.Open()
	if err != nil {
		return "", canon, false
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, maxBytes+1))
	if err != nil || int64(len(data)) > maxBytes {
		return "", canon, false
	}
	return string(data), canon, true
}

func (ce *cachedEPUB) indexOPF() epubOPFIndex {
	var idx epubOPFIndex
	if containerStr, _, ok := ce.readText("META-INF/container.xml", 256<<10); ok {
		idx.OPFPath = extractContainerOPFPath([]byte(containerStr))
	}
	if idx.OPFPath == "" {
		for name := range ce.files {
			if strings.HasSuffix(strings.ToLower(name), ".opf") {
				idx.OPFPath = name
				break
			}
		}
	}
	if idx.OPFPath == "" {
		return idx
	}
	opfStr, canonOPF, ok := ce.readText(idx.OPFPath, epubMaxInlineMeta)
	if !ok {
		return idx
	}
	idx.OPFPath = canonOPF
	opfDir := path.Dir(canonOPF)
	if opfDir == "." {
		opfDir = ""
	}
	resolveRel := func(baseDir, href string) string {
		href = strings.TrimSpace(href)
		if hash := strings.IndexByte(href, '#'); hash >= 0 {
			href = href[:hash]
		}
		if href == "" {
			return ""
		}
		if unesc, err := url.PathUnescape(href); err == nil {
			href = unesc
		}
		joined := href
		if baseDir != "" {
			joined = path.Join(baseDir, href)
		}
		clean, ok := normalizeArchiveEntryPath(joined)
		if !ok {
			return ""
		}
		return clean
	}

	manifest := map[string]epubManifestItem{}
	var spineIDs []string
	var spineLinear []bool
	var tocNCXID string
	var guideTextHref string

	dec := xml.NewDecoder(bytes.NewReader([]byte(opfStr)))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch strings.ToLower(se.Name.Local) {
		case "item":
			var it epubManifestItem
			for _, attr := range se.Attr {
				switch strings.ToLower(attr.Name.Local) {
				case "id":
					it.ID = strings.TrimSpace(attr.Value)
				case "href":
					it.Href = strings.TrimSpace(attr.Value)
				case "media-type":
					it.MediaType = strings.ToLower(strings.TrimSpace(attr.Value))
				case "properties":
					it.Properties = strings.ToLower(strings.TrimSpace(attr.Value))
				}
			}
			if it.ID != "" && it.Href != "" {
				manifest[it.ID] = it
				resolved := resolveRel(opfDir, it.Href)
				if resolved != "" {
					if idx.NavPath == "" && hasSpaceToken(it.Properties, "nav") {
						idx.NavPath = resolved
					}
					if it.MediaType == "text/css" || strings.HasSuffix(strings.ToLower(resolved), ".css") {
						idx.CSSPaths = append(idx.CSSPaths, resolved)
					}
				}
			}
		case "spine":
			for _, attr := range se.Attr {
				if strings.ToLower(attr.Name.Local) == "toc" {
					tocNCXID = strings.TrimSpace(attr.Value)
				}
			}
		case "itemref":
			var idref string
			linear := true
			for _, attr := range se.Attr {
				switch strings.ToLower(attr.Name.Local) {
				case "idref":
					idref = strings.TrimSpace(attr.Value)
				case "linear":
					if strings.EqualFold(strings.TrimSpace(attr.Value), "no") {
						linear = false
					}
				}
			}
			if idref != "" {
				spineIDs = append(spineIDs, idref)
				spineLinear = append(spineLinear, linear)
			}
		case "reference":
			if guideTextHref == "" {
				var refType, refHref string
				for _, attr := range se.Attr {
					switch strings.ToLower(attr.Name.Local) {
					case "type":
						refType = strings.ToLower(strings.TrimSpace(attr.Value))
					case "href":
						refHref = strings.TrimSpace(attr.Value)
					}
				}
				if refHref != "" && (hasSpaceToken(refType, "text") || hasSpaceToken(refType, "bodymatter")) {
					guideTextHref = resolveRel(opfDir, refHref)
				}
			}
		}
	}

	if tocNCXID != "" {
		if it, ok := manifest[tocNCXID]; ok {
			idx.NCXPath = resolveRel(opfDir, it.Href)
		}
	}
	if idx.NCXPath == "" {
		for _, it := range manifest {
			if strings.Contains(it.MediaType, "dtbncx") || strings.HasSuffix(strings.ToLower(it.Href), ".ncx") {
				idx.NCXPath = resolveRel(opfDir, it.Href)
				break
			}
		}
	}

	for i, idref := range spineIDs {
		it, ok := manifest[idref]
		if !ok {
			continue
		}
		resolved := resolveRel(opfDir, it.Href)
		if resolved == "" {
			continue
		}
		idx.SpinePaths = append(idx.SpinePaths, resolved)
		idx.SpineLinear = append(idx.SpineLinear, spineLinear[i])
	}

	// Match foliate-js goToTextStart(): landmarks (bodymatter/text) first, then guide, then first linear spine section.
	if idx.NavPath != "" {
		if navStr, canonNav, ok := ce.readText(idx.NavPath, epubMaxInlineMeta); ok {
			navDir := path.Dir(canonNav)
			if navDir == "." {
				navDir = ""
			}
			if lmHref := extractNavTextStartHref([]byte(navStr)); lmHref != "" {
				idx.TextStartPath = resolveRel(navDir, lmHref)
			}
		}
	}
	if idx.TextStartPath == "" && guideTextHref != "" {
		idx.TextStartPath = guideTextHref
	}
	if idx.TextStartPath == "" {
		for i, sp := range idx.SpinePaths {
			if i < len(idx.SpineLinear) && idx.SpineLinear[i] {
				idx.TextStartPath = sp
				break
			}
		}
	}
	if idx.TextStartPath == "" && len(idx.SpinePaths) > 0 {
		idx.TextStartPath = idx.SpinePaths[0]
	}

	return idx
}

func (ce *cachedEPUB) parseEncryptedURIs() []string {
	encStr, _, ok := ce.readText("META-INF/encryption.xml", 256<<10)
	if !ok || encStr == "" {
		return nil
	}
	var out []string
	dec := xml.NewDecoder(bytes.NewReader([]byte(encStr)))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok || !strings.EqualFold(se.Name.Local, "CipherReference") {
			continue
		}
		for _, attr := range se.Attr {
			if strings.EqualFold(attr.Name.Local, "URI") {
				if uri := strings.TrimSpace(attr.Value); uri != "" {
					out = append(out, uri)
				}
			}
		}
	}
	return out
}

func extractContainerOPFPath(data []byte) string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok || !strings.EqualFold(se.Name.Local, "rootfile") {
			continue
		}
		var fullPath, mediaType string
		for _, attr := range se.Attr {
			switch strings.ToLower(attr.Name.Local) {
			case "full-path":
				fullPath = strings.TrimSpace(attr.Value)
			case "media-type":
				mediaType = strings.TrimSpace(attr.Value)
			}
		}
		if fullPath != "" && (mediaType == "" || strings.EqualFold(mediaType, "application/oebps-package+xml")) {
			return fullPath
		}
	}
	return ""
}

func extractNavTextStartHref(navBytes []byte) string {
	dec := xml.NewDecoder(bytes.NewReader(navBytes))
	inLandmarks := false
	navDepth := 0
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := strings.ToLower(t.Name.Local)
			if local == "nav" {
				if inLandmarks {
					navDepth++
				} else {
					for _, attr := range t.Attr {
						if strings.ToLower(attr.Name.Local) == "type" && hasSpaceToken(strings.ToLower(attr.Value), "landmarks") {
							inLandmarks = true
							navDepth = 1
							break
						}
					}
				}
			} else if inLandmarks && local == "a" {
				var href, epubType string
				for _, attr := range t.Attr {
					switch strings.ToLower(attr.Name.Local) {
					case "href":
						href = strings.TrimSpace(attr.Value)
					case "type":
						epubType = strings.ToLower(strings.TrimSpace(attr.Value))
					}
				}
				if href != "" && (hasSpaceToken(epubType, "bodymatter") || hasSpaceToken(epubType, "text")) {
					return href
				}
			}
		case xml.EndElement:
			if inLandmarks && strings.EqualFold(t.Name.Local, "nav") {
				navDepth--
				if navDepth <= 0 {
					inLandmarks = false
				}
			}
		}
	}
	return ""
}

func hasSpaceToken(s, target string) bool {
	for _, field := range strings.Fields(s) {
		if field == target {
			return true
		}
	}
	return false
}

func versionMatchesSHA(v, sha string) bool {
	return v != "" && (v == sha || (len(sha) >= 12 && v == sha[:12]))
}

func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	if strings.TrimSpace(ifNoneMatch) == "*" {
		return true
	}
	stripWeak := func(s string) string {
		s = strings.TrimSpace(s)
		return strings.TrimPrefix(s, "W/")
	}
	target := stripWeak(etag)
	for _, part := range strings.Split(ifNoneMatch, ",") {
		if stripWeak(part) == target {
			return true
		}
	}
	return false
}

func contentTypeForEPUBEntry(entryPath string) string {
	ext := strings.ToLower(path.Ext(entryPath))
	switch ext {
	case ".xhtml", ".xht":
		return "application/xhtml+xml; charset=utf-8"
	case ".html", ".htm":
		return "text/html; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".xml", ".opf":
		return "application/xml; charset=utf-8"
	case ".ncx":
		return "application/x-dtbncx+xml; charset=utf-8"
	case ".smil":
		return "application/smil+xml; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".avif":
		return "image/avif"
	case ".bmp":
		return "image/bmp"
	case ".woff":
		return "font/woff"
	case ".woff2":
		return "font/woff2"
	case ".ttf":
		return "font/ttf"
	case ".otf":
		return "font/otf"
	case ".mp3":
		return "audio/mpeg"
	case ".m4a":
		return "audio/mp4"
	case ".ogg":
		return "audio/ogg"
	case ".mp4":
		return "video/mp4"
	default:
		if guessed := mime.TypeByExtension(ext); guessed != "" {
			return guessed
		}
		return "application/octet-stream"
	}
}

func (s *Server) bookEpubInit(w http.ResponseWriter, r *http.Request) {
	sha, format, _, _, err := s.store.GetBookFileMeta(r.Context(), r.PathValue("id"))
	if err != nil {
		apiError(w, err)
		return
	}
	if format != "epub" {
		writeError(w, http.StatusBadRequest, "仅支持 EPUB 格式按需加载")
		return
	}

	chapterIdx := -1
	chapterTag := "start"
	if rawCh := strings.TrimSpace(r.URL.Query().Get("chapter")); rawCh != "" {
		parsed, err := strconv.Atoi(rawCh)
		if err == nil && parsed >= 0 {
			chapterIdx = parsed
			chapterTag = strconv.Itoa(parsed)
		}
	}

	shortSHA := sha
	if len(shortSHA) > 16 {
		shortSHA = shortSHA[:16]
	}
	etag := fmt.Sprintf(`"%s-init-%s"`, shortSHA, chapterTag)
	if versionMatchesSHA(r.URL.Query().Get("v"), sha) {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	fullPath := s.store.OriginalPath(sha, format)
	ce, release, err := s.epubCache.Acquire(sha, fullPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "原件文件缺失或无法解析")
		return
	}
	defer release()

	inlineText := make(map[string]string, 12)
	addInline := func(target string, maxBytes int64) {
		if target == "" {
			return
		}
		if text, canon, ok := ce.readText(target, maxBytes); ok {
			inlineText[canon] = text
		}
	}

	addInline("META-INF/container.xml", 256<<10)
	addInline(ce.opf.OPFPath, epubMaxInlineMeta)
	addInline("META-INF/encryption.xml", 256<<10)
	addInline("META-INF/com.apple.ibooks.display-options.xml", 64<<10)
	addInline("META-INF/com.kobobooks.display-options.xml", 64<<10)
	addInline(ce.opf.NavPath, epubMaxInlineMeta)
	addInline(ce.opf.NCXPath, epubMaxInlineMeta)

	// Inline small stylesheets so the first chapter needs zero extra CSS round-trips.
	var cssTotal int
	cssCount := 0
	for _, cssPath := range ce.opf.CSSPaths {
		if cssCount >= epubMaxInlineCSSCnt || cssTotal >= epubMaxInlineCSS {
			break
		}
		if _, exists := inlineText[cssPath]; exists {
			continue
		}
		if text, canon, ok := ce.readText(cssPath, int64(epubMaxInlineCSS-cssTotal)); ok {
			inlineText[canon] = text
			cssTotal += len(text)
			cssCount++
		}
	}

	// Inline the target opening chapter so the first page paints after a single HTTP round-trip.
	var targetChapterPath string
	if chapterIdx >= 0 && chapterIdx < len(ce.opf.SpinePaths) {
		targetChapterPath = ce.opf.SpinePaths[chapterIdx]
	} else {
		targetChapterPath = ce.opf.TextStartPath
	}
	addInline(targetChapterPath, epubMaxInlineChapter)

	// If default start chapter differs from spine[0] and spine[0] is tiny, include it too as fallback.
	if chapterIdx < 0 && len(ce.opf.SpinePaths) > 0 && ce.opf.SpinePaths[0] != targetChapterPath {
		addInline(ce.opf.SpinePaths[0], 64<<10)
	}

	encrypted := ce.encrypted
	if encrypted == nil {
		encrypted = []string{}
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"entries":    ce.entries,
		"inlineText": inlineText,
		"encrypted":  encrypted,
	})
}

func (s *Server) bookEpubEntry(w http.ResponseWriter, r *http.Request) {
	sha, format, _, _, err := s.store.GetBookFileMeta(r.Context(), r.PathValue("id"))
	if err != nil {
		apiError(w, err)
		return
	}
	if format != "epub" {
		writeError(w, http.StatusBadRequest, "仅支持 EPUB 格式按需加载")
		return
	}

	rawEntry := r.PathValue("path")
	if _, ok := normalizeArchiveEntryPath(rawEntry); !ok {
		writeError(w, http.StatusBadRequest, "无效的资源路径")
		return
	}

	fullPath := s.store.OriginalPath(sha, format)
	ce, release, err := s.epubCache.Acquire(sha, fullPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "原件文件缺失或无法解析")
		return
	}
	defer release()

	zf, canon := ce.lookup(rawEntry)
	if zf == nil {
		writeError(w, http.StatusNotFound, "资源不存在")
		return
	}
	if zf.UncompressedSize64 > epubMaxEntryRead {
		writeError(w, http.StatusRequestEntityTooLarge, "资源超出读取限制")
		return
	}

	pathHash := sha256.Sum256([]byte(canon))
	shortSHA := sha
	if len(shortSHA) > 16 {
		shortSHA = shortSHA[:16]
	}
	etag := fmt.Sprintf(`"%s-%s"`, shortSHA, hex.EncodeToString(pathHash[:6]))
	if versionMatchesSHA(r.URL.Query().Get("v"), sha) {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	rc, err := zf.Open()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "无法读取书籍资源")
		return
	}
	defer rc.Close()

	w.Header().Set("Content-Type", contentTypeForEPUBEntry(canon))
	if zf.UncompressedSize64 > 0 {
		w.Header().Set("Content-Length", strconv.FormatUint(zf.UncompressedSize64, 10))
	}
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodHead {
		return
	}
	_, _ = io.Copy(w, io.LimitReader(rc, epubMaxEntryRead))
}
