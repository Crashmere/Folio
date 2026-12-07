package ingest

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"math"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

type TocItem struct {
	Index        int    `json:"index"`
	Title        string `json:"title"`
	Href         string `json:"href,omitempty"`
	Depth        int    `json:"depth,omitempty"`
	Kind         string `json:"kind,omitempty"`
	WordCount    int    `json:"wordCount,omitempty"`
	ChapterCount int    `json:"chapterCount,omitempty"`
	CoverEntry   string `json:"coverEntry,omitempty"`
}

type ChapterData struct {
	Index   int
	Title   string
	Content string
}

type BookData struct {
	Title         string
	Author        string
	Series        string
	SeriesIndex   *float64
	Publisher     string
	PublishedDate string
	Language      string
	Description   string
	Tags          []string
	CoverJPEG     []byte
	CoverPalette  [3]string
	PageCount     int
	WordCount     int
	VolumeCount   int
	ChapterCount  int
	TOC           []TocItem
	Chapters      []ChapterData
}

var defaultPalettes = [][3]string{
	{"#2F4858", "#86BBD8", "#F7F9FB"},
	{"#3D5A58", "#A3B18A", "#FAF9F6"},
	{"#4A3B32", "#C9A27E", "#FAF6F0"},
	{"#2E3A46", "#9CB4CC", "#F5F7FA"},
	{"#4B384C", "#C59FC9", "#FAF5FA"},
	{"#3B4D3B", "#A7C4A0", "#F6FAF5"},
}

func DefaultPalette(seed string) [3]string {
	var h uint32 = 2166136261
	for i := 0; i < len(seed); i++ {
		h ^= uint32(seed[i])
		h *= 16777619
	}
	return defaultPalettes[int(h)%len(defaultPalettes)]
}

// ParseBook extracts metadata, cover thumbnail, TOC, and searchable chapter text from an e-book file.
func ParseBook(filePath, format, originalFilename string) (*BookData, error) {
	format = strings.ToLower(strings.TrimSpace(format))
	fallbackTitle := strings.TrimSpace(strings.TrimSuffix(filepath.Base(originalFilename), filepath.Ext(originalFilename)))
	if fallbackTitle == "" {
		fallbackTitle = "未命名书籍"
	}

	var data *BookData
	var err error
	switch format {
	case "epub":
		data, err = parseEPUB(filePath)
	case "txt", "md":
		data, err = parseTextFile(filePath, format, fallbackTitle)
	case "pdf":
		data, err = parsePDF(filePath, fallbackTitle)
	case "mobi", "azw3":
		data, err = parseMOBI(filePath, fallbackTitle)
	default:
		return nil, fmt.Errorf("unsupported format: %s", format)
	}
	if err != nil {
		// Graceful fallback for partially malformed non-text binaries so upload still succeeds.
		if format == "txt" || format == "md" {
			return nil, err
		}
		data = &BookData{
			Title:        fallbackTitle,
			Author:       "未知作者",
			CoverPalette: DefaultPalette(originalFilename),
		}
	}

	if strings.TrimSpace(data.Title) == "" {
		data.Title = fallbackTitle
	}
	if strings.TrimSpace(data.Author) == "" {
		data.Author = "未知作者"
	}
	if data.Series == "" {
		if s, idx := InferSeriesFromFilename(originalFilename); s != "" {
			data.Series = s
			if data.SeriesIndex == nil {
				data.SeriesIndex = idx
			}
		}
	}
	if data.CoverPalette[0] == "" {
		data.CoverPalette = DefaultPalette(data.Title + "|" + data.Author)
	}
	data.Tags = NormalizeTags(data.Tags)
	return data, nil
}

// NormalizeCoverJPEG decodes a cover image, scales it proportionally to at most maxSide pixels,
// encodes baseline JPEG, and extracts a 3-color UI palette.
func NormalizeCoverJPEG(raw []byte, maxSide int) ([]byte, [3]string, error) {
	if len(raw) == 0 {
		return nil, [3]string{}, fmt.Errorf("empty image")
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, [3]string{}, err
	}
	bounds := src.Bounds()
	w, h := bounds.Dx(), bounds.Dy()
	if w <= 0 || h <= 0 {
		return nil, [3]string{}, fmt.Errorf("invalid image dimensions")
	}

	var dst image.Image = src
	if maxSide > 0 && (w > maxSide || h > maxSide) {
		var nw, nh int
		if w >= h {
			nw = maxSide
			nh = int(math.Round(float64(h) * float64(maxSide) / float64(w)))
		} else {
			nh = maxSide
			nw = int(math.Round(float64(w) * float64(maxSide) / float64(h)))
		}
		if nw < 1 {
			nw = 1
		}
		if nh < 1 {
			nh = 1
		}
		rgba := image.NewRGBA(image.Rect(0, 0, nw, nh))
		// Composite onto opaque white first in case source PNG/WebP has alpha transparency.
		draw.Draw(rgba, rgba.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
		draw.CatmullRom.Scale(rgba, rgba.Bounds(), src, bounds, draw.Over, nil)
		dst = rgba
	} else {
		rgba := image.NewRGBA(image.Rect(0, 0, w, h))
		draw.Draw(rgba, rgba.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
		draw.Draw(rgba, rgba.Bounds(), src, bounds.Min, draw.Over)
		dst = rgba
	}

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 86}); err != nil {
		return nil, [3]string{}, err
	}
	palette := ExtractPalette(dst)
	return buf.Bytes(), palette, nil
}

// ExtractPalette computes a cohesive [background, accent, text] hex triplet from a cover image.
func ExtractPalette(img image.Image) [3]string {
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	if w == 0 || h == 0 {
		return defaultPalettes[0]
	}
	stepX := max(1, w/24)
	stepY := max(1, h/24)

	var sumR, sumG, sumB, count float64
	var bestAccentR, bestAccentG, bestAccentB uint8 = 160, 175, 190
	var bestSat float64 = -1

	for y := b.Min.Y; y < b.Max.Y; y += stepY {
		for x := b.Min.X; x < b.Max.X; x += stepX {
			r32, g32, b32, _ := img.At(x, y).RGBA()
			r, g, bl := float64(r32>>8), float64(g32>>8), float64(b32>>8)
			sumR += r
			sumG += g
			sumB += bl
			count++

			mx := math.Max(r, math.Max(g, bl))
			mn := math.Min(r, math.Min(g, bl))
			sat := 0.0
			if mx > 0 {
				sat = (mx - mn) / mx
			}
			lum := (0.299*r + 0.587*g + 0.114*bl) / 255.0
			score := sat * (1.0 - math.Abs(lum-0.55))
			if score > bestSat && lum > 0.18 && lum < 0.88 {
				bestSat = score
				bestAccentR, bestAccentG, bestAccentB = uint8(r), uint8(g), uint8(bl)
			}
		}
	}
	if count == 0 {
		return defaultPalettes[0]
	}
	// Deepen the background color slightly so frosted hero cards have rich tone.
	avgR := clampByte(sumR / count * 0.72)
	avgG := clampByte(sumG / count * 0.72)
	avgB := clampByte(sumB / count * 0.72)
	bgHex := fmt.Sprintf("#%02X%02X%02X", avgR, avgG, avgB)
	accHex := fmt.Sprintf("#%02X%02X%02X", bestAccentR, bestAccentG, bestAccentB)
	lum := 0.299*float64(avgR) + 0.587*float64(avgG) + 0.114*float64(avgB)
	fgHex := "#FAF9F6"
	if lum > 165 {
		fgHex = "#1D1D1F"
	}
	return [3]string{bgHex, accHex, fgHex}
}

func clampByte(v float64) uint8 {
	if v < 20 {
		return 20
	}
	if v > 235 {
		return 235
	}
	return uint8(math.Round(v))
}

// CountWords counts CJK characters individually and contiguous non-CJK alphanumeric runs as one word.
func CountWords(text string) int {
	count := 0
	inLatin := false
	for _, r := range text {
		if isCJK(r) {
			if inLatin {
				count++
				inLatin = false
			}
			count++
		} else if unicode.IsLetter(r) || unicode.IsDigit(r) {
			inLatin = true
		} else {
			if inLatin {
				count++
				inLatin = false
			}
		}
	}
	if inLatin {
		count++
	}
	return count
}

func isCJK(r rune) bool {
	return unicode.Is(unicode.Han, r) ||
		unicode.Is(unicode.Hiragana, r) ||
		unicode.Is(unicode.Katakana, r) ||
		unicode.Is(unicode.Hangul, r)
}

func NormalizeTags(tags []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(tags))
	for _, raw := range tags {
		parts := strings.FieldsFunc(raw, func(r rune) bool {
			return r == ',' || r == '，' || r == ';' || r == '；' || r == '/' || r == '|'
		})
		for _, p := range parts {
			t := strings.TrimSpace(strings.TrimPrefix(p, "#"))
			if t == "" || len([]rune(t)) > 32 {
				continue
			}
			key := strings.ToLower(t)
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, t)
			if len(out) >= 12 {
				return out
			}
		}
	}
	return out
}

var (
	reSeriesDash  = regexp.MustCompile(`^(.+?)\s+(\d+(?:\.\d+)?)\s*[-–—:：]\s*.+$`)
	reSeriesVol   = regexp.MustCompile(`^(.+?)\s*(?:第\s*(\d+(?:\.\d+)?)\s*[卷部册辑季]|(?:vol\.?|book|part|#)\s*(\d+(?:\.\d+)?))\b`)
	reSeriesTrail = regexp.MustCompile(`^(.+?)\s+(\d+(?:\.\d+)?)$`)
)

// InferSeriesFromFilename matches common naming schemes like "三体 01 - 三体.epub".
func InferSeriesFromFilename(filename string) (string, *float64) {
	base := strings.TrimSpace(strings.TrimSuffix(filepath.Base(filename), filepath.Ext(filename)))
	if base == "" {
		return "", nil
	}
	if m := reSeriesDash.FindStringSubmatch(base); len(m) == 3 {
		name := strings.TrimSpace(m[1])
		if name != "" {
			if v, err := strconv.ParseFloat(m[2], 64); err == nil && v >= 0 {
				return name, &v
			}
		}
	}
	if m := reSeriesVol.FindStringSubmatch(base); len(m) == 4 {
		name := strings.TrimSpace(m[1])
		numStr := m[2]
		if numStr == "" {
			numStr = m[3]
		}
		if name != "" {
			if v, err := strconv.ParseFloat(numStr, 64); err == nil && v >= 0 {
				return name, &v
			}
		}
	}
	if m := reSeriesTrail.FindStringSubmatch(base); len(m) == 3 {
		name := strings.TrimSpace(m[1])
		if name != "" && len([]rune(name)) >= 2 {
			if v, err := strconv.ParseFloat(m[2], 64); err == nil && v > 0 && v < 1000 {
				return name, &v
			}
		}
	}
	return "", nil
}
