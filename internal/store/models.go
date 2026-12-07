package store

import (
	"errors"

	"github.com/Crashmere/Folio/internal/ingest"
)

var (
	ErrNotFound = errors.New("not found")
	ErrInvalid  = errors.New("invalid input")
	ErrConflict = errors.New("conflict")
)

const (
	ScopeNormal = "normal"
	ScopeHidden = "hidden"
)

func NormalizeScope(raw string) string {
	if raw == ScopeHidden {
		return ScopeHidden
	}
	return ScopeNormal
}

type Book struct {
	ID                  string           `json:"id"`
	SHA256              string           `json:"sha256"`
	Format              string           `json:"format"`
	OriginalFilename    string           `json:"originalFilename"`
	FileSizeBytes       int64            `json:"fileSizeBytes"`
	Title               string           `json:"title"`
	TitlePinyin         string           `json:"titlePinyin,omitempty"`
	Author              string           `json:"author"`
	Series              string           `json:"series,omitempty"`
	SeriesIndex         *float64         `json:"seriesIndex,omitempty"`
	Publisher           string           `json:"publisher,omitempty"`
	PublishedDate       string           `json:"publishedDate,omitempty"`
	Language            string           `json:"language,omitempty"`
	Description         string           `json:"description"`
	Tags                []string         `json:"tags"`
	ShelfStatus         string           `json:"shelfStatus"`
	Hidden              bool             `json:"hidden"`
	CoverSource         string           `json:"coverSource"`
	HasCustomCover      bool             `json:"hasCustomCover"`
	CoverURL            string           `json:"coverUrl,omitempty"`
	EpubURL             string           `json:"epubUrl"`
	CoverPalette        [3]string        `json:"coverPalette"`
	PageCount            int              `json:"pageCount"`
	WordCount            int              `json:"wordCount"`
	ProgressPercent      int              `json:"progressPercent"`
	ProgressExact        float64          `json:"progressExact,omitempty"`
	CurrentChapterIndex  int              `json:"currentChapterIndex"`
	CurrentChapterTitle  string           `json:"currentChapterTitle,omitempty"`
	CurrentVolumeTitle   string           `json:"currentVolumeTitle,omitempty"`
	CurrentVolumePercent int              `json:"currentVolumePercent,omitempty"`
	LastCfi              string           `json:"lastCfi,omitempty"`
	ReadingSeconds       int              `json:"readingSeconds"`
	LastReadAt           string           `json:"lastReadAt,omitempty"`
	AddedAt              string           `json:"addedAt"`
	UpdatedAt            string           `json:"updatedAt"`
	TrashedAt            string           `json:"trashedAt,omitempty"`
	IndexStatus          string           `json:"indexStatus"`
	VolumeCount          int              `json:"volumeCount,omitempty"`
	ChapterCount         int              `json:"chapterCount,omitempty"`
	TOCCount             int              `json:"tocCount,omitempty"`
	TOC                  []ingest.TocItem `json:"toc,omitempty"`
	Chapters             []Chapter        `json:"chapters"`
}

type Chapter struct {
	Index      int      `json:"index"`
	Title      string   `json:"title"`
	Content    string   `json:"content,omitempty"`
	Paragraphs []string `json:"paragraphs"`
}

type Bookmark struct {
	ID           string  `json:"id"`
	BookID       string  `json:"bookId"`
	ChapterIndex int     `json:"chapterIndex"`
	SectionPage  *int    `json:"sectionPage,omitempty"`
	PageNumber   *int    `json:"pageNumber,omitempty"`
	Cfi          string  `json:"cfi,omitempty"`
	Locator      string  `json:"locator,omitempty"`
	ChapterTitle string  `json:"chapterTitle"`
	Percent      int     `json:"percent"`
	Excerpt      string  `json:"excerpt"`
	CreatedAt    string  `json:"createdAt"`
}

type Highlight struct {
	ID           string   `json:"id"`
	BookID       string   `json:"bookId"`
	ChapterIndex int      `json:"chapterIndex"`
	Cfi          string   `json:"cfi,omitempty"`
	ChapterTitle string   `json:"chapterTitle"`
	PageNumber   int      `json:"pageNumber"`
	Percent      float64  `json:"percent,omitempty"`
	Text         string   `json:"text"`
	Note         string   `json:"note,omitempty"`
	Color        string   `json:"color"`
	Style        string   `json:"style"`
	Tags         []string `json:"tags"`
	Pinned       bool     `json:"pinned,omitempty"`
	CreatedAt    string   `json:"createdAt"`
	UpdatedAt    string   `json:"updatedAt,omitempty"`
}

type BookNote struct {
	ID           string   `json:"id"`
	BookID       string   `json:"bookId"`
	Kind         string   `json:"kind"`
	ChapterIndex int      `json:"chapterIndex"`
	ChapterTitle string   `json:"chapterTitle,omitempty"`
	Title        string   `json:"title,omitempty"`
	Content      string   `json:"content"`
	Tags         []string `json:"tags"`
	Pinned       bool     `json:"pinned,omitempty"`
	CreatedAt    string   `json:"createdAt"`
	UpdatedAt    string   `json:"updatedAt"`
}

type DailyStat struct {
	Date    string   `json:"date"`
	Label   string   `json:"label"`
	Minutes int      `json:"minutes"`
	BookIDs []string `json:"bookIds"`
}

type Upload struct {
	ID             string `json:"id"`
	SHA256         string `json:"sha256"`
	Filename       string `json:"filename"`
	Format         string `json:"format"`
	TotalSize      int64  `json:"totalSize"`
	UploadedOffset int64  `json:"uploadedOffset"`
	Status         string `json:"status"`
	Scope          string `json:"scope"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
}

type CompleteUploadOptions struct {
	ReplaceBookID       string `json:"replaceBookId"`
	PreserveCustomCover bool   `json:"preserveCustomCover"`
	PreserveTags        bool   `json:"preserveTags"`
}

type SearchMatch struct {
	ChapterIndex int    `json:"chapterIndex"`
	ChapterTitle string `json:"chapterTitle"`
	Snippet      string `json:"snippet"`
}

type SeriesSummary struct {
	Name          string `json:"name"`
	Count         int    `json:"count"`
	FinishedCount int    `json:"finishedCount"`
}

type LibraryResponse struct {
	Books         []Book          `json:"books"`
	Bookmarks     []Bookmark      `json:"bookmarks"`
	Highlights    []Highlight     `json:"highlights"`
	BookNotes     []BookNote      `json:"bookNotes"`
	DailyStats    []DailyStat     `json:"dailyStats"`
	AnnualGoal    int             `json:"annualGoal"`
	Tags          []string        `json:"tags"`
	SeriesSummary []SeriesSummary `json:"seriesSummary"`
	StatusCounts  map[string]int  `json:"statusCounts"`
	TodayMinutes  int             `json:"todayMinutes"`
	WeekMinutes   int             `json:"weekMinutes"`
}

type BookPatch struct {
	HasTitle         bool
	Title            string
	HasAuthor        bool
	Author           string
	HasSeries        bool
	Series           *string
	HasSeriesIndex   bool
	SeriesIndex      *float64
	HasPublisher     bool
	Publisher        *string
	HasPublishedDate bool
	PublishedDate    *string
	HasDescription   bool
	Description      string
	HasTags          bool
	Tags             []string
	HasShelfStatus   bool
	ShelfStatus      string
	HasHidden        bool
	Hidden           bool
}

type ProgressInput struct {
	Locator      string  `json:"locator"`
	Cfi          string  `json:"cfi"`
	ChapterIndex int     `json:"chapterIndex"`
	ChapterTitle string  `json:"chapterTitle"`
	Percent      float64 `json:"percent"`
	DeviceLabel  string  `json:"deviceLabel"`
	UpdatedAt    string  `json:"updatedAt"`
}

type BookmarkInput struct {
	Locator      string `json:"locator"`
	Cfi          string `json:"cfi"`
	ChapterIndex int    `json:"chapterIndex"`
	SectionPage  *int   `json:"sectionPage"`
	PageNumber   *int   `json:"pageNumber"`
	ChapterTitle string `json:"chapterTitle"`
	Excerpt      string `json:"excerpt"`
	Percent      int    `json:"percent"`
}

type HighlightInput struct {
	ChapterIndex int      `json:"chapterIndex"`
	Cfi          string   `json:"cfi"`
	ChapterTitle string   `json:"chapterTitle"`
	PageNumber   int      `json:"pageNumber"`
	Percent      float64  `json:"percent"`
	Text         string   `json:"text"`
	Note         string   `json:"note"`
	Color        string   `json:"color"`
	Style        string   `json:"style"`
	Tags         []string `json:"tags"`
	Pinned       *bool    `json:"pinned"`
}

type HighlightPatch struct {
	Note   *string   `json:"note"`
	Color  *string   `json:"color"`
	Style  *string   `json:"style"`
	Tags   *[]string `json:"tags"`
	Pinned *bool     `json:"pinned"`
}

type BookNoteInput struct {
	Kind         string   `json:"kind"`
	ChapterIndex int      `json:"chapterIndex"`
	ChapterTitle string   `json:"chapterTitle"`
	Title        string   `json:"title"`
	Content      string   `json:"content"`
	Tags         []string `json:"tags"`
	Pinned       bool     `json:"pinned"`
}

type BookNotePatch struct {
	Title        *string   `json:"title"`
	Content      *string   `json:"content"`
	ChapterIndex *int      `json:"chapterIndex"`
	ChapterTitle *string   `json:"chapterTitle"`
	Tags         *[]string `json:"tags"`
	Pinned       *bool     `json:"pinned"`
}

type SessionInput struct {
	ID            string `json:"id"`
	BookID        string `json:"bookId"`
	StartedAt     string `json:"startedAt"`
	EndedAt       string `json:"endedAt"`
	ActiveSeconds int    `json:"activeSeconds"`
	Completed     bool   `json:"completed"`
}

type BookFilter struct {
	Scope   string
	Query   string
	Status  string
	Format  string
	Tag     string
	Series  string
	Trashed bool
	Sort    string
	Limit   int
	Offset  int
}
