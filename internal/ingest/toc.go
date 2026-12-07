package ingest

import (
	"math"
	"regexp"
	"sort"
	"strings"
)

const (
	TocKindVolume      = "volume"
	TocKindChapter     = "chapter"
	TocKindFrontmatter = "frontmatter"
	TocKindBackmatter  = "backmatter"
)

var (
	reFlatVolumeZh = regexp.MustCompile(`^(?:第\s*[0-9０-９零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾]+\s*[卷部册辑季篇]|(?:正文|外传|番外|前传|后传|序|终)卷|卷\s*[0-9０-９零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾]+)(?:$|[\s·•・\-—:：])`)
	reFlatVolumeEn = regexp.MustCompile(`(?i)^(?:vol(?:ume)?\.?|book|part)\s*(?:\d+|[ivxlcdm]+)(?:$|[\s·\-—:：])`)

	reFrontmatterTitle = regexp.MustCompile(`(?i)^(?:封面|封底|扉页|书名页|版权(?:页|信息|声明)?|目录|总目录|制作说明|编校说明|出版说明|内容简介|内容介绍|简介|作者简介|献词|序|序言|自序|前言|楔子|引子|导读|cover|title\s*page|copyright|contents|table\s+of\s+contents|preface|foreword|prologue)$`)
	reBackmatterTitle  = regexp.MustCompile(`(?i)^(?:后记|尾声|完本感言|感言|致谢|跋|番外|附录|名词解释|人物表|版权|afterword|epilogue|appendix|acknowledg(?:e)?ments|colophon)`)
)

// IsVolumeHeading returns true if line matches an explicit volume/part divider heading.
func IsVolumeHeading(title string) bool {
	t := strings.TrimSpace(title)
	if t == "" || len([]rune(t)) > 80 {
		return false
	}
	return reFlatVolumeZh.MatchString(t) || reFlatVolumeEn.MatchString(t)
}

func isFrontmatterTitle(title string) bool {
	t := strings.TrimSpace(title)
	return t != "" && reFrontmatterTitle.MatchString(t)
}

func isBackmatterTitle(title string) bool {
	t := strings.TrimSpace(title)
	return t != "" && reBackmatterTitle.MatchString(t)
}

// backfillMissingTOCIndices assigns valid spine indices to parent/group TOC entries
// that lack an href/content src (Index < 0) by inheriting their first descendant's index.
func backfillMissingTOCIndices(items []TocItem) {
	n := len(items)
	for i := n - 1; i >= 0; i-- {
		if items[i].Index >= 0 {
			continue
		}
		found := -1
		for j := i + 1; j < n && items[j].Depth > items[i].Depth; j++ {
			if items[j].Index >= 0 {
				found = items[j].Index
				break
			}
		}
		if found < 0 && i+1 < n && items[i+1].Index >= 0 {
			found = items[i+1].Index
		}
		if found < 0 {
			found = 0
		}
		items[i].Index = found
	}
}

// detectFlatVolumes promotes explicit volume divider rows inside a completely flat TOC
// when there are >= 2 volume markers mixed with regular chapters.
func detectFlatVolumes(items []TocItem) []TocItem {
	if len(items) < 6 {
		return items
	}
	for _, it := range items {
		if it.Depth > 0 {
			return items
		}
	}

	volIndices := make([]int, 0)
	for i, it := range items {
		if IsVolumeHeading(it.Title) {
			volIndices = append(volIndices, i)
		}
	}
	if len(volIndices) < 2 {
		return items
	}
	// Require actual chapters between volumes (avoid turning a list of short volumes into empty groups).
	nonVolCount := len(items) - len(volIndices)
	if nonVolCount < len(volIndices)*2 {
		return items
	}
	hasChaptersAfterVol := 0
	for k, vi := range volIndices {
		next := len(items)
		if k+1 < len(volIndices) {
			next = volIndices[k+1]
		}
		if next-vi-1 > 0 {
			hasChaptersAfterVol++
		}
	}
	if hasChaptersAfterVol < 2 {
		return items
	}

	volSet := make(map[int]bool, len(volIndices))
	for _, vi := range volIndices {
		volSet[vi] = true
	}

	out := make([]TocItem, len(items))
	inVolume := false
	for i, it := range items {
		cp := it
		if volSet[i] {
			cp.Depth = 0
			inVolume = true
		} else if inVolume {
			// Trailing standalone backmatter leaves remain at depth 0 only if after last volume and clearly backmatter?
			// Keep chapters inside current volume at depth 1.
			cp.Depth = 1
		} else {
			cp.Depth = 0
		}
		out[i] = cp
	}
	return out
}

// subtreeEnd returns the exclusive end index of node i's subtree in pre-order slice items.
func subtreeEnd(items []TocItem, i int) int {
	d := items[i].Depth
	j := i + 1
	for j < len(items) && items[j].Depth > d {
		j++
	}
	return j
}

// primaryVolumePositions identifies the canonical top-level volume nodes.
// If depth=0 has a single wrapper parent containing >= 2 depth=1 parent groups
// (e.g. a multi-part omnibus wrapped in one root entry), it unwraps to those depth=1 groups.
func primaryVolumePositions(items []TocItem) []int {
	n := len(items)
	if n == 0 {
		return nil
	}
	var depth0Groups []int
	for i := 0; i < n; i++ {
		if items[i].Depth == 0 && i+1 < n && items[i+1].Depth > 0 {
			depth0Groups = append(depth0Groups, i)
		}
	}
	if len(depth0Groups) >= 2 {
		return depth0Groups
	}
	if len(depth0Groups) == 1 {
		rootIdx := depth0Groups[0]
		end := subtreeEnd(items, rootIdx)
		var depth1Groups []int
		for j := rootIdx + 1; j < end; j++ {
			if items[j].Depth == 1 && j+1 < end && items[j+1].Depth > 1 {
				depth1Groups = append(depth1Groups, j)
			}
		}
		if len(depth1Groups) >= 2 {
			return depth1Groups
		}
	}
	return depth0Groups
}

// EnrichTOC classifies TOC items into volume/chapter/frontmatter/backmatter,
// computes per-chapter and per-volume word counts and chapter counts, and optionally
// attaches archive paths for volume opener cover/poster images.
func EnrichTOC(
	raw []TocItem,
	wordsBySpine map[int]int,
	volumeCoverFn func(item TocItem, firstChildSpine int) string,
) ([]TocItem, int, int) {
	if len(raw) == 0 {
		return nil, 0, 0
	}

	items := make([]TocItem, len(raw))
	copy(items, raw)
	backfillMissingTOCIndices(items)
	items = detectFlatVolumes(items)

	n := len(items)
	hasChildren := make([]bool, n)
	for i := 0; i < n; i++ {
		if i+1 < n && items[i+1].Depth > items[i].Depth {
			hasChildren[i] = true
		}
	}

	primaryVols := primaryVolumePositions(items)
	firstVolPos := -1
	lastVolEnd := -1
	if len(primaryVols) >= 2 {
		firstVolPos = primaryVols[0]
		lastVolEnd = subtreeEnd(items, primaryVols[len(primaryVols)-1])
	}

	// Build sorted unique TOC spine indices and max spine bound so multi-spine chapters
	// (e.g. Calibre *_split_000.html title page + *_split_001.html body) aggregate their
	// full contiguous spine range [start, nextTocSpine) accurately.
	maxSpine := -1
	for sp := range wordsBySpine {
		if sp > maxSpine {
			maxSpine = sp
		}
	}
	spineSeen := make(map[int]struct{}, n)
	sortedTocSpines := make([]int, 0, n)
	for _, it := range items {
		if it.Index >= 0 {
			if it.Index > maxSpine {
				maxSpine = it.Index
			}
			if _, ok := spineSeen[it.Index]; !ok {
				spineSeen[it.Index] = struct{}{}
				sortedTocSpines = append(sortedTocSpines, it.Index)
			}
		}
	}
	sort.Ints(sortedTocSpines)

	spineRangeEnd := func(start int) int {
		if start < 0 || maxSpine < start {
			return start
		}
		pos := sort.SearchInts(sortedTocSpines, start+1)
		if pos < len(sortedTocSpines) {
			return sortedTocSpines[pos]
		}
		return maxSpine + 1
	}

	// Count how many leaf TOC items share each starting spine (e.g. #fragment anchors inside one XHTML).
	leafCountAtSpine := make(map[int]int, n)
	for i := 0; i < n; i++ {
		if !hasChildren[i] && items[i].Index >= 0 {
			leafCountAtSpine[items[i].Index]++
		}
	}

	// Pass 1: assign kind & leaf word counts
	for i := 0; i < n; i++ {
		if hasChildren[i] {
			items[i].Kind = TocKindVolume
			continue
		}
		if len(primaryVols) >= 2 && items[i].Depth == 0 {
			if i < firstVolPos {
				items[i].Kind = TocKindFrontmatter
			} else if i >= lastVolEnd {
				if isFrontmatterTitle(items[i].Title) {
					items[i].Kind = TocKindFrontmatter
				} else {
					items[i].Kind = TocKindBackmatter
				}
			} else {
				items[i].Kind = TocKindChapter
			}
		} else if items[i].Depth == 0 && i < 4 && isFrontmatterTitle(items[i].Title) {
			items[i].Kind = TocKindFrontmatter
		} else if items[i].Depth == 0 && i >= n-4 && isBackmatterTitle(items[i].Title) && len(primaryVols) >= 2 {
			items[i].Kind = TocKindBackmatter
		} else {
			items[i].Kind = TocKindChapter
		}
		if wordsBySpine != nil && items[i].Index >= 0 && leafCountAtSpine[items[i].Index] == 1 {
			endSp := spineRangeEnd(items[i].Index)
			wc := 0
			for sp := items[i].Index; sp < endSp; sp++ {
				wc += wordsBySpine[sp]
			}
			if wc > 0 {
				items[i].WordCount = wc
			}
		}
	}

	// Pass 2: aggregate volume word counts, chapter counts, and optional cover entries
	for i := 0; i < n; i++ {
		if items[i].Kind != TocKindVolume {
			continue
		}
		end := subtreeEnd(items, i)
		seenSpine := make(map[int]struct{}, end-i)
		addSpineRange := func(start int) {
			if start < 0 {
				return
			}
			endSp := spineRangeEnd(start)
			for sp := start; sp < endSp; sp++ {
				seenSpine[sp] = struct{}{}
			}
		}
		leafCount := 0
		firstChildSpine := -1
		for j := i + 1; j < end; j++ {
			if firstChildSpine < 0 && items[j].Index >= 0 {
				firstChildSpine = items[j].Index
			}
			if items[j].Kind != TocKindVolume {
				leafCount++
				addSpineRange(items[j].Index)
			}
		}
		// Include opener spine range if distinct from children (e.g. volume epigraph or translator intro)
		addSpineRange(items[i].Index)
		sumWords := 0
		if wordsBySpine != nil {
			for sp := range seenSpine {
				sumWords += wordsBySpine[sp]
			}
		}
		items[i].ChapterCount = leafCount
		items[i].WordCount = sumWords
		if volumeCoverFn != nil && items[i].CoverEntry == "" {
			items[i].CoverEntry = volumeCoverFn(items[i], firstChildSpine)
		}
	}

	volCount, chapCount := SummarizeTOC(items)
	return items, volCount, chapCount
}

// SummarizeTOC returns the canonical (volumeCount, chapterCount) pair for a TOC.
// Single-volume or flat TOCs report volumeCount = 0.
func SummarizeTOC(items []TocItem) (int, int) {
	if len(items) == 0 {
		return 0, 0
	}
	primaryVols := primaryVolumePositions(items)
	volCount := 0
	if len(primaryVols) >= 2 {
		volCount = len(primaryVols)
	}
	chapCount := 0
	for i, it := range items {
		isParent := it.Kind == TocKindVolume || (i+1 < len(items) && items[i+1].Depth > it.Depth)
		if isParent {
			continue
		}
		if volCount >= 2 && it.Kind == TocKindFrontmatter {
			continue
		}
		chapCount++
	}
	if chapCount == 0 {
		chapCount = len(items)
	}
	return volCount, chapCount
}

// ResolveCurrentVolume maps a reading chapterIndex onto its enclosing primary volume
// and estimates percentage progress within that volume.
func ResolveCurrentVolume(items []TocItem, chapterIndex int) (string, int) {
	primaryVols := primaryVolumePositions(items)
	if len(primaryVols) < 2 {
		return "", 0
	}

	// Match active TOC position robustly (prefer leaf items, no early break on non-monotonic spines).
	activePos := -1
	for i, it := range items {
		isParent := it.Kind == TocKindVolume || (i+1 < len(items) && items[i+1].Depth > it.Depth)
		if it.Index == chapterIndex && !isParent {
			activePos = i
			break
		}
	}
	if activePos < 0 {
		for i, it := range items {
			if it.Index == chapterIndex {
				activePos = i
				break
			}
		}
	}
	if activePos < 0 {
		bestIdx := -1
		for i, it := range items {
			if it.Index >= 0 && it.Index <= chapterIndex {
				isParent := it.Kind == TocKindVolume || (i+1 < len(items) && items[i+1].Depth > it.Depth)
				if it.Index > bestIdx || (it.Index == bestIdx && !isParent) {
					bestIdx = it.Index
					activePos = i
				}
			}
		}
	}
	if activePos < 0 {
		return "", 0
	}

	for _, vp := range primaryVols {
		end := subtreeEnd(items, vp)
		if activePos < vp || activePos >= end {
			continue
		}
		totalLeaves := 0
		readLeaves := 0
		for j := vp + 1; j < end; j++ {
			isParent := items[j].Kind == TocKindVolume || (j+1 < len(items) && items[j+1].Depth > items[j].Depth)
			if isParent {
				continue
			}
			totalLeaves++
			if j <= activePos {
				readLeaves++
			}
		}
		pct := 0
		if totalLeaves > 0 && activePos > vp {
			pct = int(math.Round(float64(readLeaves) * 100.0 / float64(totalLeaves)))
			if pct < 1 {
				pct = 1
			}
			if pct > 100 {
				pct = 100
			}
		}
		return items[vp].Title, pct
	}
	return "", 0
}
