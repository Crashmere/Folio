package store

import (
	"slices"
	"strings"
	"unicode"

	"github.com/mozillazg/go-pinyin"
)

var titlePinyinArgs = func() pinyin.Args {
	args := pinyin.NewArgs()
	args.Heteronym = true
	return args
}()

// Like Yuyan, separate title units by spaces (one Han character or ASCII word)
// and alternative readings by slashes. Accept both v and u for u with umlaut.
func spellBookTitle(title string) string {
	var units []string
	var word strings.Builder
	flush := func() {
		if word.Len() > 0 {
			units = append(units, word.String())
			word.Reset()
		}
	}
	for _, r := range title {
		switch {
		case r <= unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r)):
			word.WriteRune(unicode.ToLower(r))
		case unicode.Is(unicode.Han, r):
			flush()
			var readings []string
			for _, reading := range pinyin.SinglePinyin(r, titlePinyinArgs) {
				for _, variant := range []string{reading, strings.ReplaceAll(reading, "v", "u")} {
					if !slices.Contains(readings, variant) {
						readings = append(readings, variant)
					}
				}
			}
			if len(readings) == 0 {
				readings = []string{string(r)}
			}
			units = append(units, strings.Join(readings, "/"))
		default:
			flush()
		}
	}
	flush()
	return strings.Join(units, " ")
}

func pinyinQuery(lower string) string {
	var query strings.Builder
	for _, r := range lower {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			query.WriteRune(r)
		case r == '\'' || unicode.IsSpace(r):
		default:
			return ""
		}
	}
	return query.String()
}

// Each consecutive unit can contribute any nonempty prefix of one of its readings.
func matchesTitlePinyin(spelling, query string) bool {
	if query == "" || len(query) > len(spelling) {
		return false
	}
	units := strings.Split(spelling, " ")
	failed := make(map[[2]int]struct{})
	var from func(int, int) bool
	from = func(unit, pos int) bool {
		if pos == len(query) {
			return true
		}
		key := [2]int{unit, pos}
		if _, seen := failed[key]; unit == len(units) || seen {
			return false
		}
		for reading := range strings.SplitSeq(units[unit], "/") {
			n := 0
			for n < len(reading) && pos+n < len(query) && reading[n] == query[pos+n] {
				n++
			}
			for ; n > 0; n-- {
				if from(unit+1, pos+n) {
					return true
				}
			}
		}
		failed[key] = struct{}{}
		return false
	}
	for start := range units {
		if from(start, 0) {
			return true
		}
	}
	return false
}
