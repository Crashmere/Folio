package ingest

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/pdfcpu/pdfcpu/pkg/api"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu"
	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/model"
)

const (
	pdfCoverTimeout   = 20 * time.Second
	pdfTextTimeout    = 60 * time.Second
	pdfInfoTimeout    = 15 * time.Second
	maxPDFTextBytes   = 64 << 20 // 64 MiB safety cap for pdftotext output
	maxPDFOutlineItem = 4000
)

func init() {
	// Keep pdfcpu purely in-memory so read-only service sandboxes (ProtectSystem=strict)
	// never trigger os.Exit(1) while trying to create ~/.config/pdfcpu.
	api.DisableConfigDir()
}

var (
	rePDFDate         = regexp.MustCompile(`^(?:D:)?(\d{4})(\d{2})?(\d{2})?`)
	rePDFInfoLine     = regexp.MustCompile(`^([A-Za-z ]+):\s*(.*)$`)
	reBlankMultiLines = regexp.MustCompile(`\n{3,}`)
)

func parsePDF(filePath, fallbackTitle string) (*BookData, error) {
	out := &BookData{
		Title:        fallbackTitle,
		Author:       "未知作者",
		CoverPalette: DefaultPalette(fallbackTitle),
	}

	var rawTOC []TocItem

	// 1. Structural parse via pure-Go pdfcpu (handles PDF 1.5+ object streams, large files, UTF-16BE Info, Outline).
	if info, toc, ok := parsePDFWithPDFCPU(filePath); ok {
		if info.PageCount > 0 {
			out.PageCount = info.PageCount
		}
		if info.Title != "" {
			out.Title = info.Title
		}
		if info.Author != "" {
			out.Author = info.Author
		}
		if info.Description != "" {
			out.Description = info.Description
		}
		if info.PublishedDate != "" {
			out.PublishedDate = info.PublishedDate
		}
		if len(info.Tags) > 0 {
			out.Tags = append(out.Tags, info.Tags...)
		}
		rawTOC = toc
	}

	// 2. Fallback to poppler pdfinfo when pdfcpu cannot read page count or metadata (e.g., quirky xref/encryption).
	if out.PageCount == 0 || out.Title == fallbackTitle || out.Author == "未知作者" {
		if pages, title, author, subject, created := extractPDFInfoPoppler(filePath); pages > 0 || title != "" || author != "" {
			if out.PageCount == 0 && pages > 0 {
				out.PageCount = pages
			}
			if out.Title == fallbackTitle && title != "" {
				out.Title = title
			}
			if out.Author == "未知作者" && author != "" {
				out.Author = author
			}
			if out.Description == "" && subject != "" {
				out.Description = subject
			}
			if out.PublishedDate == "" && created != "" {
				out.PublishedDate = created
			}
		}
	}

	// 3. First-page JPEG cover via poppler pdftoppm (isolated subprocess memory).
	if jpg, pal, ok := extractPDFCoverPoppler(filePath); ok {
		out.CoverJPEG = jpg
		out.CoverPalette = pal
	}

	// 4. Per-page text extraction via poppler pdftotext for full-text search (skips pure scanned PDFs).
	pageTexts := extractPDFPagesPoppler(filePath)
	if len(pageTexts) > out.PageCount {
		out.PageCount = len(pageTexts)
	}

	// Clamp outline page indices against final known page count.
	if out.PageCount > 0 {
		for i := range rawTOC {
			if rawTOC[i].Index >= out.PageCount {
				rawTOC[i].Index = out.PageCount - 1
				rawTOC[i].Href = fmt.Sprintf("pdf:p=%d", rawTOC[i].Index)
			}
		}
	}

	wordsBySpine := make(map[int]int)
	totalWords := 0
	for i, text := range pageTexts {
		if text == "" {
			continue
		}
		w := CountWords(text)
		if w > 0 {
			wordsBySpine[i] = w
			totalWords += w
		}
	}

	// Scanned PDFs with no real text layer have near-zero extracted tokens; skip FTS noise.
	denom := max(1, out.PageCount)
	isScanned := totalWords < 200 && float64(totalWords)/float64(denom) < 20.0
	if !isScanned && totalWords > 0 {
		out.WordCount = totalWords
		titleByPage := buildPDFPageTitleLookup(rawTOC, max(out.PageCount, len(pageTexts)))
		chapters := make([]ChapterData, 0, len(pageTexts))
		for i, text := range pageTexts {
			if text == "" {
				continue
			}
			chTitle := titleByPage[i]
			if chTitle == "" {
				chTitle = fmt.Sprintf("第 %d 页", i+1)
			}
			chapters = append(chapters, ChapterData{
				Index:   i,
				Title:   chTitle,
				Content: text,
			})
		}
		out.Chapters = chapters
	} else {
		wordsBySpine = nil
	}

	if len(rawTOC) > 0 {
		enrichedTOC, volCount, chapCount := EnrichTOC(rawTOC, wordsBySpine, nil)
		out.TOC = enrichedTOC
		out.VolumeCount = volCount
		out.ChapterCount = chapCount
	}

	return out, nil
}

type pdfStructuralInfo struct {
	PageCount     int
	Title         string
	Author        string
	Description   string
	PublishedDate string
	Tags          []string
}

func parsePDFWithPDFCPU(filePath string) (info pdfStructuralInfo, toc []TocItem, ok bool) {
	// Guard against unexpected panics inside third-party parser on corrupted binaries.
	defer func() {
		if r := recover(); r != nil {
			ok = false
		}
	}()

	f, err := os.Open(filePath)
	if err != nil {
		return info, nil, false
	}
	defer f.Close()

	conf := model.NewDefaultConfiguration()
	conf.ValidationMode = model.ValidationRelaxed
	conf.Cmd = model.LISTINFO

	pdfCtx, err := api.ReadContext(f, conf)
	if err != nil || pdfCtx == nil || pdfCtx.XRefTable == nil {
		return info, nil, false
	}
	// Best-effort validation populates Info fields and PageCount even if minor spec quirks exist.
	_ = api.ValidateContext(pdfCtx)
	if pdfCtx.PageCount <= 0 {
		_ = pdfCtx.XRefTable.EnsurePageCount()
	}
	if pdfCtx.PageCount > 0 {
		info.PageCount = pdfCtx.PageCount
	}

	xrt := pdfCtx.XRefTable
	info.Title = cleanPDFMetaString(xrt.Title, 240)
	info.Author = cleanPDFMetaString(xrt.Author, 200)
	info.Description = cleanPDFMetaString(xrt.Subject, 2000)
	if d := parsePDFDate(xrt.CreationDate); d != "" {
		info.PublishedDate = d
	}
	if kw := cleanPDFMetaString(xrt.Keywords, 500); kw != "" {
		info.Tags = NormalizeTags([]string{kw})
	} else if len(xrt.KeywordList) > 0 {
		list := make([]string, 0, len(xrt.KeywordList))
		for k := range xrt.KeywordList {
			if cleaned := cleanPDFMetaString(k, 64); cleaned != "" {
				list = append(list, cleaned)
			}
		}
		info.Tags = NormalizeTags(list)
	}

	// Extract hierarchical outline (bookmarks).
	if bms, err := pdfcpu.Bookmarks(pdfCtx); err == nil && len(bms) > 0 {
		toc = flattenPDFCPUBookmarks(bms, info.PageCount)
	}

	return info, toc, true
}

func flattenPDFCPUBookmarks(bms []pdfcpu.Bookmark, pageCount int) []TocItem {
	out := make([]TocItem, 0, len(bms)*2)
	var walk func(nodes []pdfcpu.Bookmark, depth int)
	walk = func(nodes []pdfcpu.Bookmark, depth int) {
		for _, bm := range nodes {
			if len(out) >= maxPDFOutlineItem {
				return
			}
			title := cleanPDFMetaString(bm.Title, 200)
			pageIdx := -1
			if bm.PageFrom >= 1 {
				pageIdx = bm.PageFrom - 1
				if pageCount > 0 && pageIdx >= pageCount {
					pageIdx = pageCount - 1
				}
			}
			if title != "" {
				item := TocItem{
					Index: pageIdx,
					Title: title,
					Depth: depth,
				}
				if pageIdx >= 0 {
					item.Href = fmt.Sprintf("pdf:p=%d", pageIdx)
				}
				out = append(out, item)
			}
			if len(bm.Kids) > 0 {
				walk(bm.Kids, depth+1)
			}
		}
	}
	walk(bms, 0)
	return out
}

func extractPDFInfoPoppler(filePath string) (pages int, title, author, subject, created string) {
	pdfinfo, err := exec.LookPath("pdfinfo")
	if err != nil {
		return 0, "", "", "", ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), pdfInfoTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, pdfinfo, "-enc", "UTF-8", filePath)
	raw, err := cmd.Output()
	if err != nil || len(raw) == 0 {
		return 0, "", "", "", ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		m := rePDFInfoLine.FindStringSubmatch(line)
		if len(m) != 3 {
			continue
		}
		key := strings.TrimSpace(m[1])
		val := strings.TrimSpace(m[2])
		if val == "" {
			continue
		}
		switch key {
		case "Pages":
			if n, err := strconv.Atoi(val); err == nil && n > 0 {
				pages = n
			}
		case "Title":
			title = cleanPDFMetaString(val, 240)
		case "Author":
			author = cleanPDFMetaString(val, 200)
		case "Subject":
			subject = cleanPDFMetaString(val, 2000)
		case "CreationDate":
			if d := normalizeDate(val); d != "" {
				created = d
			}
		}
	}
	return pages, title, author, subject, created
}

func extractPDFCoverPoppler(filePath string) ([]byte, [3]string, bool) {
	pdftoppm, err := exec.LookPath("pdftoppm")
	if err != nil {
		return nil, [3]string{}, false
	}
	tmpDir, err := os.MkdirTemp("", "folio-pdfcover-*")
	if err != nil {
		return nil, [3]string{}, false
	}
	defer os.RemoveAll(tmpDir)

	ctx, cancel := context.WithTimeout(context.Background(), pdfCoverTimeout)
	defer cancel()

	prefix := filepath.Join(tmpDir, "page")
	cmd := exec.CommandContext(ctx, pdftoppm, "-jpeg", "-f", "1", "-l", "1", "-singlefile", "-scale-to", "900", filePath, prefix)
	if err := cmd.Run(); err != nil {
		return nil, [3]string{}, false
	}
	raw, err := os.ReadFile(prefix + ".jpg")
	if err != nil || len(raw) == 0 {
		return nil, [3]string{}, false
	}
	jpg, pal, err := NormalizeCoverJPEG(raw, 900)
	if err != nil {
		return nil, [3]string{}, false
	}
	return jpg, pal, true
}

func extractPDFPagesPoppler(filePath string) []string {
	pdftotext, err := exec.LookPath("pdftotext")
	if err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), pdfTextTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, pdftotext, "-enc", "UTF-8", filePath, "-")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil
	}
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		return nil
	}
	data, readErr := io.ReadAll(io.LimitReader(stdout, maxPDFTextBytes))
	_ = stdout.Close()
	waitErr := cmd.Wait()
	if (readErr != nil && len(data) == 0) || (waitErr != nil && len(data) == 0) {
		return nil
	}
	if len(data) == 0 {
		return nil
	}

	// pdftotext appends \f after every page; drop the empty trailing segment after final \f.
	rawPages := bytes.Split(data, []byte{'\f'})
	if len(rawPages) > 0 && len(bytes.TrimSpace(rawPages[len(rawPages)-1])) == 0 {
		rawPages = rawPages[:len(rawPages)-1]
	}

	pages := make([]string, len(rawPages))
	for i, chunk := range rawPages {
		pages[i] = cleanPDFPageText(chunk)
	}
	return pages
}

func cleanPDFPageText(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	s := strings.ToValidUTF8(string(raw), "")
	s = strings.ReplaceAll(s, "\x00", "")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	// Filter control characters except newline and tab.
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if r == '\n' || r == '\t' || (!unicode.IsControl(r) && r != '\uFFFD') {
			b.WriteRune(r)
		}
	}
	cleaned := reBlankMultiLines.ReplaceAllString(b.String(), "\n\n")
	return strings.TrimSpace(cleaned)
}

func cleanPDFMetaString(raw string, maxRunes int) string {
	if raw == "" {
		return ""
	}
	s := strings.TrimPrefix(raw, "\uFEFF")
	s = strings.ReplaceAll(s, "\x00", "")
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "")
	}
	var b strings.Builder
	prevSpace := false
	for _, r := range s {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		if r == '\uFFFD' {
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}
	res := strings.TrimSpace(b.String())
	if res == "" {
		return ""
	}
	runes := []rune(res)
	if maxRunes > 0 && len(runes) > maxRunes {
		return strings.TrimSpace(string(runes[:maxRunes]))
	}
	return res
}

func parsePDFDate(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if m := rePDFDate.FindStringSubmatch(s); len(m) >= 2 {
		yr := m[1]
		if len(m) >= 4 && m[2] != "" && m[3] != "" {
			return yr + "-" + m[2] + "-" + m[3]
		}
		if len(m) >= 3 && m[2] != "" {
			return yr + "-" + m[2]
		}
		return yr
	}
	return normalizeDate(s)
}

func buildPDFPageTitleLookup(toc []TocItem, pageCount int) []string {
	if pageCount <= 0 {
		return nil
	}
	titles := make([]string, pageCount)
	if len(toc) == 0 {
		return titles
	}
	// Assign the deepest (most specific) outline title starting at each page, then propagate forward.
	bestDepth := make([]int, pageCount)
	for i := range bestDepth {
		bestDepth[i] = -1
	}
	for _, it := range toc {
		if it.Index < 0 || it.Index >= pageCount || it.Title == "" {
			continue
		}
		if it.Depth >= bestDepth[it.Index] {
			bestDepth[it.Index] = it.Depth
			titles[it.Index] = it.Title
		}
	}
	current := ""
	for i := 0; i < pageCount; i++ {
		if titles[i] != "" {
			current = titles[i]
		} else if current != "" {
			titles[i] = current
		}
	}
	return titles
}
