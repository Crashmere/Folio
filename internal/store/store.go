package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Crashmere/Folio/internal/ingest"
	_ "modernc.org/sqlite"
)

const (
	MaxChunkBytes = 32 << 20 // 32 MiB
	MaxBookBytes  = 2 << 30  // 2 GiB

	syncFTSMaxBytes       = 512 << 10 // <= 512 KiB chapter text: index synchronously in upload tx
	ftsBatchMaxChapters   = 25
	ftsBatchMaxBytes      = 150 << 10 // ~150 KiB (~50k CJK chars) per mini-tx (~100-200ms)
	ftsBatchYieldDuration = 15 * time.Millisecond
)

var validFormats = map[string]bool{
	"epub": true, "pdf": true, "mobi": true, "azw3": true, "txt": true, "md": true,
}

var validShelfStatuses = map[string]bool{
	"unread": true, "reading": true, "finished": true, "archived": true,
}

var validHighlightColors = map[string]bool{
	"yellow": true, "green": true, "blue": true, "pink": true, "purple": true, "red": true,
}

var validHighlightStyles = map[string]bool{
	"highlight": true, "underline": true, "squiggly": true,
}

var validBookNoteKinds = map[string]bool{
	"book": true, "chapter": true,
}

func normalizeHighlightAppearance(rawColor, rawStyle string) (string, string) {
	color := strings.TrimSpace(rawColor)
	style := strings.TrimSpace(rawStyle)
	if color == "underline" {
		if style == "" {
			style = "underline"
		}
		color = "red"
	}
	if !validHighlightColors[color] {
		color = "yellow"
	}
	if !validHighlightStyles[style] {
		style = "highlight"
	}
	return color, style
}

func normalizeNoteTags(raw []string) []string {
	if len(raw) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, t := range raw {
		clean := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(t), "#"))
		if clean == "" {
			continue
		}
		if len([]rune(clean)) > 32 {
			clean = string([]rune(clean)[:32])
		}
		key := strings.ToLower(clean)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, clean)
		if len(out) >= 20 {
			break
		}
	}
	return out
}

func marshalNoteTags(tags []string) string {
	norm := normalizeNoteTags(tags)
	if len(norm) == 0 {
		return "[]"
	}
	b, err := json.Marshal(norm)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func unmarshalNoteTags(raw string) []string {
	if raw == "" || raw == "[]" {
		return []string{}
	}
	var tags []string
	if err := json.Unmarshal([]byte(raw), &tags); err != nil {
		return []string{}
	}
	return normalizeNoteTags(tags)
}

type Store struct {
	db      *sql.DB
	rdb     *sql.DB
	dataDir string
	prefix  string

	bgCtx      context.Context
	bgCancel   context.CancelFunc
	bgDone     chan struct{}
	indexMu    sync.Mutex
	indexQueue []string
	indexSet   map[string]struct{}
	indexWake  chan struct{}
}

func Open(dataDir, prefix string) (*Store, error) {
	return openStore(dataDir, prefix, true)
}

func openStore(dataDir, prefix string, startIndexer bool) (*Store, error) {
	if dataDir == "" {
		return nil, fmt.Errorf("data directory is required")
	}
	absData, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, err
	}
	for _, sub := range []string{"", "originals", "uploads", "derived", "work"} {
		dir := filepath.Join(absData, sub)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, fmt.Errorf("create data subdir %s: %w", sub, err)
		}
	}
	dbPath := filepath.Join(absData, "folio.sqlite")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &Store{db: db, dataDir: absData, prefix: prefix}
	if err := s.initSchema(); err != nil {
		db.Close()
		return nil, err
	}

	roURI := (&url.URL{
		Scheme:   "file",
		Path:     filepath.ToSlash(dbPath),
		RawQuery: "mode=ro&_pragma=busy_timeout(5000)&_pragma=query_only(ON)",
	}).String()
	rdb, err := sql.Open("sqlite", roURI)
	if err != nil {
		db.Close()
		return nil, err
	}
	rdb.SetMaxOpenConns(8)
	rdb.SetMaxIdleConns(4)
	if err := rdb.Ping(); err != nil {
		rdb.Close()
		db.Close()
		return nil, err
	}
	s.rdb = rdb

	if startIndexer {
		s.bgCtx, s.bgCancel = context.WithCancel(context.Background())
		s.bgDone = make(chan struct{})
		s.indexSet = make(map[string]struct{})
		s.indexWake = make(chan struct{}, 1)
		go s.runFTSIndexer()
	}
	return s, nil
}

func (s *Store) Close() error {
	if s.bgCancel != nil {
		s.bgCancel()
		<-s.bgDone
	}
	var firstErr error
	if s.rdb != nil {
		if err := s.rdb.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if s.db != nil {
		if err := s.db.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (s *Store) DataDir() string {
	return s.dataDir
}

func (s *Store) Ping(ctx context.Context) error {
	var v int
	return s.rdb.QueryRowContext(ctx, "SELECT 1").Scan(&v)
}

func Check(ctx context.Context, dataDir string, full bool) (map[string]any, error) {
	st, err := openStore(dataDir, "/folio/", false)
	if err != nil {
		return nil, err
	}
	defer st.Close()

	if full {
		var integrity string
		if err := st.db.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&integrity); err != nil {
			return nil, err
		}
		if integrity != "ok" {
			return nil, fmt.Errorf("sqlite quick_check failed: %s", integrity)
		}
	} else {
		// Verify B-tree integrity for every authoritative business table during
		// release preflight without full-scanning multi-gigabyte regenerable
		// FTS5 trigram shadow tables under the 60s deployment check timeout.
		coreTables := []string{
			"books",
			"tags",
			"book_tags",
			"reading_progress",
			"bookmarks",
			"highlights",
			"book_notes",
			"reading_sessions",
			"uploads",
			"kv_settings",
		}
		for _, table := range coreTables {
			var integrity string
			if err := st.db.QueryRowContext(ctx, "PRAGMA quick_check("+table+")").Scan(&integrity); err != nil {
				return nil, fmt.Errorf("sqlite quick_check(%s): %w", table, err)
			}
			if integrity != "ok" {
				return nil, fmt.Errorf("sqlite quick_check(%s) failed: %s", table, integrity)
			}
		}
		// Lightweight readability probes for regenerable chapter & FTS5 tables.
		var probe int
		if err := st.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM book_chapters").Scan(&probe); err != nil {
			return nil, fmt.Errorf("probe book_chapters: %w", err)
		}
		if err := st.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM book_fts_docsize").Scan(&probe); err != nil {
			return nil, fmt.Errorf("probe book_fts: %w", err)
		}
	}
	rows, err := st.db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if rows.Next() {
		return nil, fmt.Errorf("sqlite foreign_key_check failed")
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var bookCount int
	if err := st.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM books").Scan(&bookCount); err != nil {
		return nil, err
	}
	return map[string]any{
		"status": "ok",
		"books":  bookCount,
	}, nil
}

func (s *Store) initSchema() error {
	pragmas := []string{
		"PRAGMA journal_mode = WAL;",
		"PRAGMA foreign_keys = ON;",
		"PRAGMA busy_timeout = 5000;",
		"PRAGMA synchronous = NORMAL;",
	}
	for _, p := range pragmas {
		if _, err := s.db.Exec(p); err != nil {
			return fmt.Errorf("pragma %s: %w", p, err)
		}
	}

	ddl := []string{
		`CREATE TABLE IF NOT EXISTS books (
			id TEXT PRIMARY KEY,
			sha256 TEXT UNIQUE NOT NULL,
			format TEXT NOT NULL CHECK(format IN ('epub','pdf','mobi','azw3','txt','md')),
			original_filename TEXT NOT NULL,
			file_size INTEGER NOT NULL,
			title TEXT NOT NULL,
			author TEXT NOT NULL,
			series TEXT,
			series_index REAL,
			publisher TEXT,
			published_date TEXT,
			language TEXT,
			description TEXT NOT NULL DEFAULT '',
			shelf_status TEXT NOT NULL DEFAULT 'unread' CHECK(shelf_status IN ('unread','reading','finished','archived')),
			hidden INTEGER NOT NULL DEFAULT 0,
			cover_source TEXT NOT NULL DEFAULT 'none' CHECK(cover_source IN ('none','embedded','custom')),
			cover_path TEXT,
			cover_palette TEXT NOT NULL DEFAULT '["#3D5A58","#A3B18A","#FAF9F6"]',
			page_count INTEGER NOT NULL DEFAULT 0,
			word_count INTEGER NOT NULL DEFAULT 0,
			volume_count INTEGER NOT NULL DEFAULT 0,
			chapter_count INTEGER NOT NULL DEFAULT 0,
			toc_json TEXT NOT NULL DEFAULT '[]',
			index_status TEXT NOT NULL DEFAULT 'ready',
			index_error TEXT,
			trashed_at TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_books_status ON books(shelf_status);`,
		`CREATE INDEX IF NOT EXISTS idx_books_series ON books(series);`,
		`CREATE INDEX IF NOT EXISTS idx_books_trashed ON books(trashed_at);`,

		`CREATE TABLE IF NOT EXISTS tags (
			id TEXT PRIMARY KEY,
			name TEXT UNIQUE NOT NULL,
			created_at TEXT NOT NULL
		);`,

		`CREATE TABLE IF NOT EXISTS book_tags (
			book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
			tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
			PRIMARY KEY (book_id, tag_id)
		);`,

		`CREATE TABLE IF NOT EXISTS reading_progress (
			book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
			locator TEXT NOT NULL DEFAULT '',
			chapter_index INTEGER NOT NULL DEFAULT 0,
			chapter_title TEXT NOT NULL DEFAULT '',
			percent REAL NOT NULL DEFAULT 0,
			device_label TEXT NOT NULL DEFAULT '',
			updated_at TEXT NOT NULL
		);`,

		`CREATE TABLE IF NOT EXISTS bookmarks (
			id TEXT PRIMARY KEY,
			book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
			locator TEXT NOT NULL DEFAULT '',
			chapter_index INTEGER NOT NULL DEFAULT 0,
			chapter_title TEXT NOT NULL DEFAULT '',
			page_number INTEGER,
			section_page INTEGER,
			excerpt TEXT NOT NULL DEFAULT '',
			percent REAL NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, created_at DESC);`,

		`CREATE TABLE IF NOT EXISTS highlights (
			id TEXT PRIMARY KEY,
			book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
			chapter_index INTEGER NOT NULL DEFAULT 0,
			cfi TEXT NOT NULL DEFAULT '',
			chapter_title TEXT NOT NULL DEFAULT '',
			page_number INTEGER NOT NULL DEFAULT 1,
			percent REAL NOT NULL DEFAULT 0,
			text TEXT NOT NULL,
			note TEXT NOT NULL DEFAULT '',
			color TEXT NOT NULL DEFAULT 'yellow',
			style TEXT NOT NULL DEFAULT 'highlight',
			tags_json TEXT NOT NULL DEFAULT '[]',
			pinned INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_highlights_book ON highlights(book_id, created_at DESC);`,

		`CREATE TABLE IF NOT EXISTS book_notes (
			id TEXT PRIMARY KEY,
			book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
			kind TEXT NOT NULL DEFAULT 'chapter',
			chapter_index INTEGER NOT NULL DEFAULT 0,
			chapter_title TEXT NOT NULL DEFAULT '',
			title TEXT NOT NULL DEFAULT '',
			content TEXT NOT NULL DEFAULT '',
			tags_json TEXT NOT NULL DEFAULT '[]',
			pinned INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_book_notes_book ON book_notes(book_id, kind, chapter_index, updated_at DESC);`,

		`CREATE TABLE IF NOT EXISTS reading_sessions (
			id TEXT PRIMARY KEY,
			book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
			started_at TEXT NOT NULL,
			ended_at TEXT NOT NULL,
			active_seconds INTEGER NOT NULL DEFAULT 0,
			completed INTEGER NOT NULL DEFAULT 0,
			updated_at TEXT NOT NULL
		);`,
		`CREATE INDEX IF NOT EXISTS idx_sessions_book ON reading_sessions(book_id);`,
		`CREATE INDEX IF NOT EXISTS idx_sessions_ended ON reading_sessions(ended_at);`,

		`CREATE TABLE IF NOT EXISTS uploads (
			id TEXT PRIMARY KEY,
			sha256 TEXT NOT NULL,
			filename TEXT NOT NULL,
			format TEXT NOT NULL,
			total_size INTEGER NOT NULL,
			uploaded_offset INTEGER NOT NULL DEFAULT 0,
			status TEXT NOT NULL DEFAULT 'uploading',
			scope TEXT NOT NULL DEFAULT 'normal',
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);`,

		`CREATE TABLE IF NOT EXISTS book_chapters (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
			chapter_index INTEGER NOT NULL,
			title TEXT NOT NULL,
			content TEXT NOT NULL,
			UNIQUE(book_id, chapter_index)
		);`,
		`CREATE INDEX IF NOT EXISTS idx_chapters_book ON book_chapters(book_id, chapter_index);`,

		`CREATE VIRTUAL TABLE IF NOT EXISTS book_fts USING fts5(
			book_id UNINDEXED,
			chapter_index UNINDEXED,
			title,
			content,
			tokenize='trigram'
		);`,

		`CREATE TABLE IF NOT EXISTS kv_settings (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);`,
	}

	for _, stmt := range ddl {
		if _, err := s.db.Exec(stmt); err != nil {
			return fmt.Errorf("init schema: %w", err)
		}
	}
	// Additive migrations for existing catalogs created before hidden mode and volume metadata.
	if err := s.ensureColumn("books", "hidden", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("migrate books.hidden: %w", err)
	}
	if err := s.ensureColumn("books", "volume_count", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("migrate books.volume_count: %w", err)
	}
	if err := s.ensureColumn("books", "chapter_count", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("migrate books.chapter_count: %w", err)
	}
	if err := s.ensureColumn("uploads", "scope", "TEXT NOT NULL DEFAULT 'normal'"); err != nil {
		return fmt.Errorf("migrate uploads.scope: %w", err)
	}
	if err := s.ensureColumn("highlights", "style", "TEXT NOT NULL DEFAULT 'highlight'"); err != nil {
		return fmt.Errorf("migrate highlights.style: %w", err)
	}
	if err := s.ensureColumn("highlights", "percent", "REAL NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("migrate highlights.percent: %w", err)
	}
	if err := s.ensureColumn("highlights", "tags_json", "TEXT NOT NULL DEFAULT '[]'"); err != nil {
		return fmt.Errorf("migrate highlights.tags_json: %w", err)
	}
	if err := s.ensureColumn("highlights", "pinned", "INTEGER NOT NULL DEFAULT 0"); err != nil {
		return fmt.Errorf("migrate highlights.pinned: %w", err)
	}
	// Normalize legacy color='underline' highlights to style='underline', color='red'.
	if _, err := s.db.Exec(`UPDATE highlights SET style = 'underline', color = 'red' WHERE color = 'underline' AND style = 'highlight';`); err != nil {
		return fmt.Errorf("normalize legacy underline highlights: %w", err)
	}
	if _, err := s.db.Exec(`CREATE INDEX IF NOT EXISTS idx_books_hidden ON books(hidden);`); err != nil {
		return fmt.Errorf("create idx_books_hidden: %w", err)
	}
	return nil
}

func (s *Store) ensureColumn(table, column, def string) error {
	rows, err := s.db.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var (
			cid       int
			name      string
			colType   string
			notNull   int
			dfltValue sql.NullString
			pk        int
		)
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dfltValue, &pk); err != nil {
			return err
		}
		if name == column {
			return nil
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	_, err = s.db.Exec(`ALTER TABLE ` + table + ` ADD COLUMN ` + column + ` ` + def)
	return err
}

func scopeHiddenFlag(scope string) int {
	if NormalizeScope(scope) == ScopeHidden {
		return 1
	}
	return 0
}

func newID(prefix string, nbytes int) string {
	b := make([]byte, nbytes)
	_, _ = rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

func nowUTC() string {
	return time.Now().UTC().Format(time.RFC3339)
}

func isValidSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func (s *Store) OriginalPath(sha, format string) string {
	return filepath.Join(s.dataDir, "originals", sha[:2], sha+"."+format)
}

func (s *Store) CoverFilePath(coverRel string) string {
	if coverRel == "" || strings.Contains(coverRel, "/") || strings.Contains(coverRel, "\\") || strings.Contains(coverRel, "..") {
		return ""
	}
	return filepath.Join(s.dataDir, "derived", coverRel)
}

func (s *Store) uploadPartPath(id string) string {
	return filepath.Join(s.dataDir, "uploads", id+".part")
}

// Library returns the complete scoped bootstrap payload for Folio's UI in one round-trip.
func (s *Store) Library(ctx context.Context, scope string) (*LibraryResponse, error) {
	scope = NormalizeScope(scope)
	books, err := s.listBooksInternal(ctx, true, scope)
	if err != nil {
		return nil, err
	}
	bookmarks, err := s.listBookmarksInternal(ctx, "", scope)
	if err != nil {
		return nil, err
	}
	highlights, err := s.listHighlightsInternal(ctx, "", scope)
	if err != nil {
		return nil, err
	}
	bookNotes, err := s.listBookNotesInternal(ctx, "", scope)
	if err != nil {
		return nil, err
	}
	dailyStats, err := s.DailyStats(ctx, 7, scope)
	if err != nil {
		return nil, err
	}
	goal := s.AnnualGoal(ctx)

	statusCounts := map[string]int{
		"unread": 0, "reading": 0, "finished": 0, "archived": 0, "trashed": 0,
	}
	tagSet := map[string]bool{}
	seriesMap := map[string]*SeriesSummary{}

	for _, b := range books {
		if b.TrashedAt != "" {
			statusCounts["trashed"]++
			continue
		}
		statusCounts[b.ShelfStatus]++
		for _, t := range b.Tags {
			tagSet[t] = true
		}
		if b.Series != "" {
			ss := seriesMap[b.Series]
			if ss == nil {
				ss = &SeriesSummary{Name: b.Series}
				seriesMap[b.Series] = ss
			}
			ss.Count++
			if b.ShelfStatus == "finished" || b.ProgressPercent >= 100 {
				ss.FinishedCount++
			}
		}
	}

	tags := make([]string, 0, len(tagSet))
	for t := range tagSet {
		tags = append(tags, t)
	}
	sort.Strings(tags)

	seriesSummary := make([]SeriesSummary, 0, len(seriesMap))
	for _, ss := range seriesMap {
		seriesSummary = append(seriesSummary, *ss)
	}
	sort.Slice(seriesSummary, func(i, j int) bool { return seriesSummary[i].Name < seriesSummary[j].Name })

	todayMins := 0
	weekMins := 0
	if len(dailyStats) > 0 {
		todayMins = dailyStats[len(dailyStats)-1].Minutes
		for _, d := range dailyStats {
			weekMins += d.Minutes
		}
	}

	return &LibraryResponse{
		Books:         books,
		Bookmarks:     bookmarks,
		Highlights:    highlights,
		BookNotes:     bookNotes,
		DailyStats:    dailyStats,
		AnnualGoal:    goal,
		Tags:          tags,
		SeriesSummary: seriesSummary,
		StatusCounts:  statusCounts,
		TodayMinutes:  todayMins,
		WeekMinutes:   weekMins,
	}, nil
}

func (s *Store) ListBooks(ctx context.Context, filter BookFilter) ([]Book, int, error) {
	all, err := s.listBooksInternal(ctx, true, NormalizeScope(filter.Scope))
	if err != nil {
		return nil, 0, err
	}
	q := strings.ToLower(strings.TrimSpace(filter.Query))
	spelledQuery := pinyinQuery(q)
	filtered := make([]Book, 0, len(all))
	for _, b := range all {
		if filter.Trashed {
			if b.TrashedAt == "" {
				continue
			}
		} else {
			if b.TrashedAt != "" {
				continue
			}
			if filter.Status != "" && filter.Status != "all" && b.ShelfStatus != filter.Status {
				continue
			}
			if filter.Format != "" && filter.Format != "all" && b.Format != filter.Format {
				continue
			}
			if filter.Series != "" && b.Series != filter.Series {
				continue
			}
			if filter.Tag != "" {
				found := false
				for _, t := range b.Tags {
					if t == filter.Tag {
						found = true
						break
					}
				}
				if !found {
					continue
				}
			}
			if q != "" {
				if !strings.Contains(strings.ToLower(b.Title), q) &&
					!strings.Contains(strings.ToLower(b.Author), q) &&
					!strings.Contains(strings.ToLower(b.Series), q) &&
					!matchesTitlePinyin(b.TitlePinyin, spelledQuery) {
					continue
				}
			}
		}
		filtered = append(filtered, b)
	}

	sort.SliceStable(filtered, func(i, j int) bool {
		a, b := filtered[i], filtered[j]
		switch filter.Sort {
		case "title":
			return a.Title < b.Title
		case "progress":
			return a.ProgressPercent > b.ProgressPercent
		case "added":
			return a.AddedAt > b.AddedAt
		default:
			ka := a.LastReadAt
			if ka == "" {
				ka = a.AddedAt
			}
			kb := b.LastReadAt
			if kb == "" {
				kb = b.AddedAt
			}
			return ka > kb
		}
	})

	total := len(filtered)
	if filter.Offset > 0 {
		if filter.Offset >= len(filtered) {
			return []Book{}, total, nil
		}
		filtered = filtered[filter.Offset:]
	}
	if filter.Limit > 0 && len(filtered) > filter.Limit {
		filtered = filtered[:filter.Limit]
	}
	return filtered, total, nil
}

func (s *Store) listBooksInternal(ctx context.Context, includeAll bool, scope string) ([]Book, error) {
	hiddenFlag := scopeHiddenFlag(scope)

	// Tags lookup
	tagMap := map[string][]string{}
	tRows, err := s.rdb.QueryContext(ctx, `
		SELECT bt.book_id, t.name
		FROM book_tags bt
		JOIN tags t ON t.id = bt.tag_id
		JOIN books b ON b.id = bt.book_id
		WHERE b.hidden = ?
		ORDER BY t.name ASC
	`, hiddenFlag)
	if err != nil {
		return nil, err
	}
	for tRows.Next() {
		var bid, name string
		if err := tRows.Scan(&bid, &name); err != nil {
			tRows.Close()
			return nil, err
		}
		tagMap[bid] = append(tagMap[bid], name)
	}
	tRows.Close()

	// Reading seconds lookup
	secMap := map[string]int{}
	sRows, err := s.rdb.QueryContext(ctx, `
		SELECT rs.book_id, COALESCE(SUM(rs.active_seconds), 0)
		FROM reading_sessions rs
		JOIN books b ON b.id = rs.book_id
		WHERE b.hidden = ?
		GROUP BY rs.book_id
	`, hiddenFlag)
	if err != nil {
		return nil, err
	}
	for sRows.Next() {
		var bid string
		var secs int
		if err := sRows.Scan(&bid, &secs); err != nil {
			sRows.Close()
			return nil, err
		}
		secMap[bid] = secs
	}
	sRows.Close()

	query := `
		SELECT
			b.id, b.sha256, b.format, b.original_filename, b.file_size,
			b.title, b.author, b.series, b.series_index, b.publisher, b.published_date,
			b.language, b.description, b.shelf_status, b.hidden, b.cover_source, b.cover_path,
			b.cover_palette, b.page_count, b.word_count, b.volume_count, b.chapter_count,
			COALESCE(json_array_length(b.toc_json), 0), b.index_status,
			b.trashed_at, b.created_at, b.updated_at,
			COALESCE(rp.locator, ''), COALESCE(rp.chapter_index, 0), COALESCE(rp.chapter_title, ''),
			COALESCE(rp.percent, 0), COALESCE(rp.updated_at, '')
		FROM books b
		LEFT JOIN reading_progress rp ON rp.book_id = b.id
		WHERE b.hidden = ?
		ORDER BY b.created_at DESC
	`
	rows, err := s.rdb.QueryContext(ctx, query, hiddenFlag)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	books := make([]Book, 0)
	activeVolBookIdx := map[string]int{}
	for rows.Next() {
		bk, err := s.scanBookRow(rows, tagMap, secMap, false)
		if err != nil {
			return nil, err
		}
		if includeAll || bk.TrashedAt == "" {
			if bk.ProgressPercent > 0 && (bk.VolumeCount >= 2 || bk.TOCCount > 0) {
				activeVolBookIdx[bk.ID] = len(books)
			}
			books = append(books, bk)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Populate current volume title & within-volume progress for actively read books
	if len(activeVolBookIdx) > 0 {
		vRows, err := s.rdb.QueryContext(ctx, `
			SELECT b.id, b.toc_json
			FROM books b
			JOIN reading_progress rp ON rp.book_id = b.id
			WHERE b.hidden = ? AND rp.percent > 0 AND b.toc_json <> '[]'
		`, hiddenFlag)
		if err == nil {
			for vRows.Next() {
				var bid, tocJSON string
				if err := vRows.Scan(&bid, &tocJSON); err != nil {
					continue
				}
				idx, ok := activeVolBookIdx[bid]
				if !ok || tocJSON == "" || tocJSON == "[]" {
					continue
				}
				var toc []ingest.TocItem
				if err := json.Unmarshal([]byte(tocJSON), &toc); err != nil || len(toc) == 0 {
					continue
				}
				if books[idx].VolumeCount == 0 && books[idx].ChapterCount == 0 {
					vc, cc := ingest.SummarizeTOC(toc)
					books[idx].VolumeCount = vc
					books[idx].ChapterCount = cc
				}
				volTitle, volPct := ingest.ResolveCurrentVolume(toc, books[idx].CurrentChapterIndex)
				books[idx].CurrentVolumeTitle = volTitle
				books[idx].CurrentVolumePercent = volPct
			}
			vRows.Close()
		}
	}
	return books, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func (s *Store) scanBookRow(sc rowScanner, tagMap map[string][]string, secMap map[string]int, includeTOC bool) (Book, error) {
	var (
		b            Book
		hiddenInt    int
		series       sql.NullString
		seriesIdx    sql.NullFloat64
		publisher    sql.NullString
		pubDate      sql.NullString
		lang         sql.NullString
		coverPath    sql.NullString
		paletteJSON  string
		tocJSON      string
		tocCount     int
		trashedAt    sql.NullString
		rpLocator    string
		rpChapIdx    int
		rpChapTitle  string
		rpPercent    float64
		rpUpdatedAt  string
	)
	var tocDest any = &tocCount
	if includeTOC {
		tocDest = &tocJSON
	}
	err := sc.Scan(
		&b.ID, &b.SHA256, &b.Format, &b.OriginalFilename, &b.FileSizeBytes,
		&b.Title, &b.Author, &series, &seriesIdx, &publisher, &pubDate,
		&lang, &b.Description, &b.ShelfStatus, &hiddenInt, &b.CoverSource, &coverPath,
		&paletteJSON, &b.PageCount, &b.WordCount, &b.VolumeCount, &b.ChapterCount,
		tocDest, &b.IndexStatus,
		&trashedAt, &b.AddedAt, &b.UpdatedAt,
		&rpLocator, &rpChapIdx, &rpChapTitle, &rpPercent, &rpUpdatedAt,
	)
	if err != nil {
		return Book{}, err
	}
	b.Hidden = hiddenInt != 0
	b.TitlePinyin = spellBookTitle(b.Title)
	if series.Valid {
		b.Series = series.String
	}
	if seriesIdx.Valid {
		v := seriesIdx.Float64
		b.SeriesIndex = &v
	}
	if publisher.Valid {
		b.Publisher = publisher.String
	}
	if pubDate.Valid {
		b.PublishedDate = pubDate.String
	}
	if lang.Valid {
		b.Language = lang.String
	}
	if trashedAt.Valid {
		b.TrashedAt = trashedAt.String
	}
	b.HasCustomCover = coverPath.Valid && coverPath.String != ""
	if b.HasCustomCover {
		ver := strings.TrimSuffix(coverPath.String, filepath.Ext(coverPath.String))
		b.CoverURL = fmt.Sprintf("%sapi/books/%s/cover?v=%s", s.prefix, b.ID, ver)
	}
	if ver := b.SHA256; ver != "" {
		if len(ver) > 12 {
			ver = ver[:12]
		}
		b.EpubURL = fmt.Sprintf("%sapi/books/%s/file?v=%s", s.prefix, b.ID, ver)
	} else {
		b.EpubURL = fmt.Sprintf("%sapi/books/%s/file", s.prefix, b.ID)
	}

	if err := json.Unmarshal([]byte(paletteJSON), &b.CoverPalette); err != nil || b.CoverPalette[0] == "" {
		b.CoverPalette = ingest.DefaultPalette(b.Title + "|" + b.Author)
	}
	b.ProgressPercent = int(math.Round(rpPercent))
	if rpPercent > 0 {
		b.ProgressExact = math.Round(rpPercent*10) / 10
	}
	b.CurrentChapterIndex = rpChapIdx
	b.CurrentChapterTitle = rpChapTitle
	b.LastCfi = rpLocator
	b.LastReadAt = rpUpdatedAt
	b.ReadingSeconds = secMap[b.ID]
	b.Chapters = []Chapter{}
	if includeTOC {
		if tocJSON != "" && tocJSON != "[]" {
			var toc []ingest.TocItem
			if err := json.Unmarshal([]byte(tocJSON), &toc); err == nil {
				b.TOCCount = len(toc)
				b.TOC = toc
				if b.VolumeCount == 0 && b.ChapterCount == 0 {
					vc, cc := ingest.SummarizeTOC(toc)
					b.VolumeCount = vc
					b.ChapterCount = cc
				}
				if rpPercent > 0 {
					volTitle, volPct := ingest.ResolveCurrentVolume(toc, rpChapIdx)
					b.CurrentVolumeTitle = volTitle
					b.CurrentVolumePercent = volPct
				}
			}
		}
	} else {
		b.TOCCount = tocCount
	}
	if tags := tagMap[b.ID]; len(tags) > 0 {
		b.Tags = tags
	} else {
		b.Tags = []string{}
	}
	return b, nil
}

type sqlQueryer interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func (s *Store) GetBook(ctx context.Context, id string) (*Book, error) {
	return s.getBookWith(ctx, s.rdb, id, "", true)
}

func (s *Store) GetBookScoped(ctx context.Context, id, scope string) (*Book, error) {
	return s.getBookWith(ctx, s.rdb, id, NormalizeScope(scope), true)
}

func (s *Store) getBookWith(ctx context.Context, q sqlQueryer, id, scope string, includeTOC bool) (*Book, error) {
	var tags []string
	tRows, err := q.QueryContext(ctx, `
		SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
		WHERE bt.book_id = ? ORDER BY t.name ASC`, id)
	if err != nil {
		return nil, err
	}
	for tRows.Next() {
		var n string
		if err := tRows.Scan(&n); err != nil {
			tRows.Close()
			return nil, err
		}
		tags = append(tags, n)
	}
	if err := tRows.Err(); err != nil {
		tRows.Close()
		return nil, err
	}
	tRows.Close()

	var secs int
	_ = q.QueryRowContext(ctx, `SELECT COALESCE(SUM(active_seconds), 0) FROM reading_sessions WHERE book_id = ?`, id).Scan(&secs)

	tocExpr := `COALESCE(json_array_length(b.toc_json), 0)`
	if includeTOC {
		tocExpr = `b.toc_json`
	}
	query := `
		SELECT
			b.id, b.sha256, b.format, b.original_filename, b.file_size,
			b.title, b.author, b.series, b.series_index, b.publisher, b.published_date,
			b.language, b.description, b.shelf_status, b.hidden, b.cover_source, b.cover_path,
			b.cover_palette, b.page_count, b.word_count, b.volume_count, b.chapter_count,
			` + tocExpr + `, b.index_status,
			b.trashed_at, b.created_at, b.updated_at,
			COALESCE(rp.locator, ''), COALESCE(rp.chapter_index, 0), COALESCE(rp.chapter_title, ''),
			COALESCE(rp.percent, 0), COALESCE(rp.updated_at, '')
		FROM books b
		LEFT JOIN reading_progress rp ON rp.book_id = b.id
		WHERE b.id = ?`
	args := []any{id}
	if scope != "" {
		query += ` AND b.hidden = ?`
		args = append(args, scopeHiddenFlag(scope))
	}
	row := q.QueryRowContext(ctx, query, args...)
	bk, err := s.scanBookRow(row, map[string][]string{id: tags}, map[string]int{id: secs}, includeTOC)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if !includeTOC && bk.ProgressPercent > 0 && (bk.VolumeCount >= 2 || bk.TOCCount > 0) {
		var tocJSON string
		if err := q.QueryRowContext(ctx, `SELECT toc_json FROM books WHERE id = ?`, id).Scan(&tocJSON); err == nil && tocJSON != "" && tocJSON != "[]" {
			var toc []ingest.TocItem
			if err := json.Unmarshal([]byte(tocJSON), &toc); err == nil && len(toc) > 0 {
				if bk.VolumeCount == 0 && bk.ChapterCount == 0 {
					bk.VolumeCount, bk.ChapterCount = ingest.SummarizeTOC(toc)
				}
				bk.CurrentVolumeTitle, bk.CurrentVolumePercent = ingest.ResolveCurrentVolume(toc, bk.CurrentChapterIndex)
			}
		}
	}
	return &bk, nil
}

func (s *Store) GetBookFileMeta(ctx context.Context, id string) (sha, format, origName, coverRel string, err error) {
	var cp sql.NullString
	err = s.rdb.QueryRowContext(ctx, `SELECT sha256, format, original_filename, cover_path FROM books WHERE id = ?`, id).
		Scan(&sha, &format, &origName, &cp)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", "", "", ErrNotFound
	}
	if cp.Valid {
		coverRel = cp.String
	}
	return sha, format, origName, coverRel, err
}

func (s *Store) PatchBook(ctx context.Context, id, scope string, patch BookPatch) (*Book, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var exists int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ? AND hidden = ?`, id, scopeHiddenFlag(scope)).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}

	sets := []string{"updated_at = ?"}
	args := []any{nowUTC()}

	if patch.HasTitle {
		t := strings.TrimSpace(patch.Title)
		if t == "" {
			return nil, fmt.Errorf("%w: title cannot be empty", ErrInvalid)
		}
		sets = append(sets, "title = ?")
		args = append(args, t)
	}
	if patch.HasAuthor {
		a := strings.TrimSpace(patch.Author)
		if a == "" {
			a = "未知作者"
		}
		sets = append(sets, "author = ?")
		args = append(args, a)
	}
	if patch.HasSeries {
		if patch.Series == nil || strings.TrimSpace(*patch.Series) == "" {
			sets = append(sets, "series = NULL")
			if !patch.HasSeriesIndex {
				sets = append(sets, "series_index = NULL")
			}
		} else {
			sets = append(sets, "series = ?")
			args = append(args, strings.TrimSpace(*patch.Series))
		}
	}
	if patch.HasSeriesIndex {
		if patch.SeriesIndex == nil {
			sets = append(sets, "series_index = NULL")
		} else {
			sets = append(sets, "series_index = ?")
			args = append(args, *patch.SeriesIndex)
		}
	}
	if patch.HasPublisher {
		if patch.Publisher == nil || strings.TrimSpace(*patch.Publisher) == "" {
			sets = append(sets, "publisher = NULL")
		} else {
			sets = append(sets, "publisher = ?")
			args = append(args, strings.TrimSpace(*patch.Publisher))
		}
	}
	if patch.HasPublishedDate {
		if patch.PublishedDate == nil || strings.TrimSpace(*patch.PublishedDate) == "" {
			sets = append(sets, "published_date = NULL")
		} else {
			sets = append(sets, "published_date = ?")
			args = append(args, strings.TrimSpace(*patch.PublishedDate))
		}
	}
	if patch.HasDescription {
		sets = append(sets, "description = ?")
		args = append(args, strings.TrimSpace(patch.Description))
	}
	if patch.HasShelfStatus {
		if !validShelfStatuses[patch.ShelfStatus] {
			return nil, fmt.Errorf("%w: invalid shelfStatus", ErrInvalid)
		}
		sets = append(sets, "shelf_status = ?")
		args = append(args, patch.ShelfStatus)
	}
	if patch.HasHidden {
		hiddenInt := 0
		if patch.Hidden {
			hiddenInt = 1
		}
		sets = append(sets, "hidden = ?")
		args = append(args, hiddenInt)
	}

	args = append(args, id)
	if _, err := tx.ExecContext(ctx, "UPDATE books SET "+strings.Join(sets, ", ")+" WHERE id = ?", args...); err != nil {
		return nil, err
	}

	if patch.HasShelfStatus && patch.ShelfStatus == "unread" {
		if _, err := tx.ExecContext(ctx, `DELETE FROM reading_progress WHERE book_id = ?`, id); err != nil {
			return nil, err
		}
	}

	if patch.HasTags {
		if err := replaceBookTagsTx(ctx, tx, id, ingest.NormalizeTags(patch.Tags)); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.GetBook(ctx, id)
}

func replaceBookTagsTx(ctx context.Context, tx *sql.Tx, bookID string, tags []string) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM book_tags WHERE book_id = ?`, bookID); err != nil {
		return err
	}
	now := nowUTC()
	for _, name := range tags {
		var tagID string
		err := tx.QueryRowContext(ctx, `SELECT id FROM tags WHERE name = ?`, name).Scan(&tagID)
		if errors.Is(err, sql.ErrNoRows) {
			tagID = newID("tg", 12)
			if _, err := tx.ExecContext(ctx, `INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)`, tagID, name, now); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)`, bookID, tagID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) ReplaceCover(ctx context.Context, id, scope string, rawImage []byte) (*Book, error) {
	var oldCover sql.NullString
	if err := s.db.QueryRowContext(ctx, `SELECT cover_path FROM books WHERE id = ? AND hidden = ?`, id, scopeHiddenFlag(scope)).Scan(&oldCover); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}

	jpg, palette, err := ingest.NormalizeCoverJPEG(rawImage, 1000)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid cover image: %v", ErrInvalid, err)
	}
	sum := sha256.Sum256(jpg)
	coverRel := fmt.Sprintf("%s_%s.jpg", id, hex.EncodeToString(sum[:4]))
	dst := filepath.Join(s.dataDir, "derived", coverRel)
	if err := writeAtomic(dst, jpg, 0o600); err != nil {
		return nil, err
	}

	palJSON, _ := json.Marshal(palette)
	if _, err := s.db.ExecContext(ctx, `
		UPDATE books
		SET cover_source = 'custom', cover_path = ?, cover_palette = ?, updated_at = ?
		WHERE id = ?`, coverRel, string(palJSON), nowUTC(), id); err != nil {
		_ = os.Remove(dst)
		return nil, err
	}
	if oldCover.Valid && oldCover.String != "" && oldCover.String != coverRel {
		if oldPath := s.CoverFilePath(oldCover.String); oldPath != "" {
			_ = os.Remove(oldPath)
		}
	}
	return s.GetBook(ctx, id)
}

// ReindexBookTOC re-parses the immutable original file to refresh derived TOC structure,
// volume/chapter counts, per-volume word counts, and volume opener cover paths without
// modifying originals, metadata edits, custom covers, progress, bookmarks, or highlights.
// For PDFs, it also refreshes page count, embedded first-page cover (when not custom),
// and per-page text / FTS5 search index.
func (s *Store) ReindexBookTOC(ctx context.Context, id, scope string) (*Book, error) {
	var (
		sha, format, origName, coverSource string
		oldCoverPath                       sql.NullString
	)
	query := `SELECT sha256, format, original_filename, cover_source, cover_path FROM books WHERE id = ?`
	args := []any{id}
	if scope != "" {
		query += ` AND hidden = ?`
		args = append(args, scopeHiddenFlag(scope))
	}
	err := s.rdb.QueryRowContext(ctx, query, args...).Scan(&sha, &format, &origName, &coverSource, &oldCoverPath)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}

	origPath := s.OriginalPath(sha, format)
	if _, err := os.Stat(origPath); err != nil {
		return nil, fmt.Errorf("%w: original file missing", ErrNotFound)
	}

	parsed, err := ingest.ParseBook(origPath, format, origName)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalid, err)
	}

	tocJSON := "[]"
	if len(parsed.TOC) > 0 {
		if b, err := json.Marshal(parsed.TOC); err == nil {
			tocJSON = string(b)
		}
	}

	now := nowUTC()
	if format != "pdf" {
		if parsed.WordCount > 0 {
			_, err = s.db.ExecContext(ctx, `
				UPDATE books
				SET toc_json = ?, volume_count = ?, chapter_count = ?, word_count = ?, updated_at = ?
				WHERE id = ?`,
				tocJSON, parsed.VolumeCount, parsed.ChapterCount, parsed.WordCount, now, id)
		} else {
			_, err = s.db.ExecContext(ctx, `
				UPDATE books
				SET toc_json = ?, volume_count = ?, chapter_count = ?, updated_at = ?
				WHERE id = ?`,
				tocJSON, parsed.VolumeCount, parsed.ChapterCount, now, id)
		}
		if err != nil {
			return nil, err
		}
		return s.getBookWith(ctx, s.db, id, "", true)
	}

	// PDF reindex: refresh page_count, TOC, non-custom embedded cover, and per-page FTS chapters.
	newCoverRel := ""
	newCoverSource := coverSource
	var newPaletteJSON string
	if coverSource != "custom" && len(parsed.CoverJPEG) > 0 {
		csum := sha256.Sum256(parsed.CoverJPEG)
		candidate := fmt.Sprintf("%s_%s.jpg", id, hex.EncodeToString(csum[:4]))
		if err := writeAtomic(filepath.Join(s.dataDir, "derived", candidate), parsed.CoverJPEG, 0o600); err == nil {
			newCoverRel = candidate
			newCoverSource = "embedded"
			if b, err := json.Marshal(parsed.CoverPalette); err == nil {
				newPaletteJSON = string(b)
			}
		}
	}

	syncFTS := shouldIndexFTSSync(parsed.Chapters)
	indexStatus := "ready"
	if len(parsed.Chapters) > 0 && !syncFTS {
		indexStatus = "indexing"
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		if newCoverRel != "" {
			if p := s.CoverFilePath(newCoverRel); p != "" {
				_ = os.Remove(p)
			}
		}
		return nil, err
	}
	defer tx.Rollback()

	if newCoverRel != "" && newPaletteJSON != "" {
		_, err = tx.ExecContext(ctx, `
			UPDATE books
			SET toc_json = ?, volume_count = ?, chapter_count = ?, page_count = CASE WHEN ? > 0 THEN ? ELSE page_count END,
			    word_count = ?, index_status = ?, index_error = NULL,
			    cover_source = ?, cover_path = ?, cover_palette = ?, updated_at = ?
			WHERE id = ?`,
			tocJSON, parsed.VolumeCount, parsed.ChapterCount, parsed.PageCount, parsed.PageCount,
			parsed.WordCount, indexStatus, newCoverSource, newCoverRel, newPaletteJSON, now, id)
	} else {
		_, err = tx.ExecContext(ctx, `
			UPDATE books
			SET toc_json = ?, volume_count = ?, chapter_count = ?, page_count = CASE WHEN ? > 0 THEN ? ELSE page_count END,
			    word_count = ?, index_status = ?, index_error = NULL, updated_at = ?
			WHERE id = ?`,
			tocJSON, parsed.VolumeCount, parsed.ChapterCount, parsed.PageCount, parsed.PageCount,
			parsed.WordCount, indexStatus, now, id)
	}
	if err != nil {
		return nil, err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM book_chapters WHERE book_id = ?`, id); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM book_fts WHERE book_id = ?`, id); err != nil {
		return nil, err
	}
	if err := insertBookChaptersTx(ctx, tx, id, parsed.Chapters, syncFTS); err != nil {
		return nil, err
	}

	bk, err := s.getBookWith(ctx, tx, id, "", true)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	if newCoverRel != "" && oldCoverPath.Valid && oldCoverPath.String != "" && oldCoverPath.String != newCoverRel {
		if p := s.CoverFilePath(oldCoverPath.String); p != "" {
			_ = os.Remove(p)
		}
	}
	if len(parsed.Chapters) > 0 && !syncFTS {
		s.enqueueFTSIndex(id)
	}
	return bk, nil
}

func (s *Store) TrashBook(ctx context.Context, id, scope string) (*Book, error) {
	now := nowUTC()
	res, err := s.db.ExecContext(ctx, `UPDATE books SET trashed_at = ?, updated_at = ? WHERE id = ? AND hidden = ?`, now, now, id, scopeHiddenFlag(scope))
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.GetBook(ctx, id)
}

func (s *Store) RestoreBook(ctx context.Context, id, scope string) (*Book, error) {
	res, err := s.db.ExecContext(ctx, `UPDATE books SET trashed_at = NULL, updated_at = ? WHERE id = ? AND hidden = ?`, nowUTC(), id, scopeHiddenFlag(scope))
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.GetBook(ctx, id)
}

func (s *Store) PurgeBooks(ctx context.Context, ids []string, scope string) (int, error) {
	if len(ids) == 0 {
		return 0, fmt.Errorf("%w: ids required", ErrInvalid)
	}
	hiddenFlag := scopeHiddenFlag(scope)
	type purgeFile struct {
		sha, format, coverRel string
	}
	var toClean []purgeFile

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	purged := 0
	for _, id := range ids {
		var sha, format string
		var coverRel, trashedAt sql.NullString
		err := tx.QueryRowContext(ctx, `SELECT sha256, format, cover_path, trashed_at FROM books WHERE id = ? AND hidden = ?`, id, hiddenFlag).
			Scan(&sha, &format, &coverRel, &trashedAt)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return 0, err
		}
		if !trashedAt.Valid || trashedAt.String == "" {
			return 0, fmt.Errorf("%w: book must be in trash before permanent purge", ErrInvalid)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM book_fts WHERE book_id = ?`, id); err != nil {
			return 0, err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM books WHERE id = ?`, id); err != nil {
			return 0, err
		}
		purged++
		toClean = append(toClean, purgeFile{sha: sha, format: format, coverRel: coverRel.String})
	}
	// Clean orphan tags
	_, _ = tx.ExecContext(ctx, `DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM book_tags)`)

	if err := tx.Commit(); err != nil {
		return 0, err
	}

	// Remove unreferenced originals and covers on disk after commit
	for _, pf := range toClean {
		var refs int
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM books WHERE sha256 = ?`, pf.sha).Scan(&refs); err == nil && refs == 0 {
			_ = os.Remove(s.OriginalPath(pf.sha, pf.format))
		}
		if pf.coverRel != "" {
			if p := s.CoverFilePath(pf.coverRel); p != "" {
				_ = os.Remove(p)
			}
		}
	}
	return purged, nil
}

// Chapters for TXT / MD reader
func (s *Store) ListChapters(ctx context.Context, bookID string) ([]Chapter, error) {
	var exists int
	if err := s.rdb.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT chapter_index, title, content FROM book_chapters
		WHERE book_id = ? ORDER BY chapter_index ASC`, bookID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Chapter, 0)
	for rows.Next() {
		var ch Chapter
		if err := rows.Scan(&ch.Index, &ch.Title, &ch.Content); err != nil {
			return nil, err
		}
		ch.Paragraphs = splitParagraphs(ch.Content)
		out = append(out, ch)
	}
	return out, rows.Err()
}

func (s *Store) GetChapter(ctx context.Context, bookID string, index int) (*Chapter, error) {
	var ch Chapter
	err := s.rdb.QueryRowContext(ctx, `
		SELECT chapter_index, title, content FROM book_chapters
		WHERE book_id = ? AND chapter_index = ?`, bookID, index).Scan(&ch.Index, &ch.Title, &ch.Content)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	ch.Paragraphs = splitParagraphs(ch.Content)
	return &ch, nil
}

func splitParagraphs(content string) []string {
	raw := strings.Split(content, "\n")
	out := make([]string, 0, len(raw))
	for _, line := range raw {
		if t := strings.TrimSpace(line); t != "" {
			out = append(out, t)
		}
	}
	return out
}

// Reading progress
func (s *Store) SaveProgress(ctx context.Context, bookID string, in ProgressInput) (*Book, error) {
	var currentStatus string
	if err := s.db.QueryRowContext(ctx, `SELECT shelf_status FROM books WHERE id = ?`, bookID).Scan(&currentStatus); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}

	pct := in.Percent
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	locator := strings.TrimSpace(in.Locator)
	if locator == "" {
		locator = strings.TrimSpace(in.Cfi)
	}
	ts := nowUTC()
	if in.UpdatedAt != "" {
		if parsed, err := time.Parse(time.RFC3339, in.UpdatedAt); err == nil {
			// Guard against stale client timestamp overwriting newer server progress
			var prevTS string
			if err := s.db.QueryRowContext(ctx, `SELECT updated_at FROM reading_progress WHERE book_id = ?`, bookID).Scan(&prevTS); err == nil && prevTS != "" {
				if prevParsed, err := time.Parse(time.RFC3339, prevTS); err == nil && parsed.Before(prevParsed) {
					return s.getBookWith(ctx, s.db, bookID, "", false)
				}
			}
		}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO reading_progress (book_id, locator, chapter_index, chapter_title, percent, device_label, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(book_id) DO UPDATE SET
			locator = CASE WHEN excluded.locator <> '' THEN excluded.locator ELSE reading_progress.locator END,
			chapter_index = excluded.chapter_index,
			chapter_title = CASE WHEN excluded.chapter_title <> '' THEN excluded.chapter_title ELSE reading_progress.chapter_title END,
			percent = excluded.percent,
			device_label = excluded.device_label,
			updated_at = excluded.updated_at
	`, bookID, locator, in.ChapterIndex, strings.TrimSpace(in.ChapterTitle), pct, strings.TrimSpace(in.DeviceLabel), ts); err != nil {
		return nil, err
	}

	nextStatus := currentStatus
	if pct >= 100 {
		nextStatus = "finished"
	} else if currentStatus == "unread" || (currentStatus == "finished" && pct < 98) {
		nextStatus = "reading"
	}
	if nextStatus != currentStatus {
		if _, err := tx.ExecContext(ctx, `UPDATE books SET shelf_status = ?, updated_at = ? WHERE id = ?`, nextStatus, ts, bookID); err != nil {
			return nil, err
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.getBookWith(ctx, s.db, bookID, "", false)
}

// Bookmarks
func (s *Store) ListBookmarks(ctx context.Context, bookID string) ([]Bookmark, error) {
	return s.listBookmarksInternal(ctx, bookID, "")
}

func (s *Store) listBookmarksInternal(ctx context.Context, bookID, scope string) ([]Bookmark, error) {
	var rows *sql.Rows
	var err error
	if bookID != "" {
		rows, err = s.rdb.QueryContext(ctx, `
			SELECT id, book_id, locator, chapter_index, chapter_title, page_number, section_page, excerpt, percent, created_at
			FROM bookmarks WHERE book_id = ? ORDER BY created_at DESC`, bookID)
	} else {
		rows, err = s.rdb.QueryContext(ctx, `
			SELECT bm.id, bm.book_id, bm.locator, bm.chapter_index, bm.chapter_title, bm.page_number, bm.section_page, bm.excerpt, bm.percent, bm.created_at
			FROM bookmarks bm
			JOIN books b ON b.id = bm.book_id
			WHERE b.hidden = ?
			ORDER BY bm.created_at DESC`, scopeHiddenFlag(scope))
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Bookmark, 0)
	for rows.Next() {
		var bm Bookmark
		var pageNum, secPage sql.NullInt64
		var pct float64
		if err := rows.Scan(&bm.ID, &bm.BookID, &bm.Locator, &bm.ChapterIndex, &bm.ChapterTitle, &pageNum, &secPage, &bm.Excerpt, &pct, &bm.CreatedAt); err != nil {
			return nil, err
		}
		bm.Cfi = bm.Locator
		bm.Percent = int(math.Round(pct))
		if pageNum.Valid {
			v := int(pageNum.Int64)
			bm.PageNumber = &v
		}
		if secPage.Valid {
			v := int(secPage.Int64)
			bm.SectionPage = &v
		}
		out = append(out, bm)
	}
	return out, rows.Err()
}

func (s *Store) AddBookmark(ctx context.Context, bookID string, in BookmarkInput) (*Bookmark, error) {
	var exists int
	if err := s.db.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	loc := strings.TrimSpace(in.Locator)
	if loc == "" {
		loc = strings.TrimSpace(in.Cfi)
	}
	bm := Bookmark{
		ID:           newID("bm", 12),
		BookID:       bookID,
		Locator:      loc,
		Cfi:          loc,
		ChapterIndex: in.ChapterIndex,
		ChapterTitle: strings.TrimSpace(in.ChapterTitle),
		PageNumber:   in.PageNumber,
		SectionPage:  in.SectionPage,
		Excerpt:      strings.TrimSpace(in.Excerpt),
		Percent:      in.Percent,
		CreatedAt:    nowUTC(),
	}
	var pNum, sPage any
	if bm.PageNumber != nil {
		pNum = *bm.PageNumber
	}
	if bm.SectionPage != nil {
		sPage = *bm.SectionPage
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO bookmarks (id, book_id, locator, chapter_index, chapter_title, page_number, section_page, excerpt, percent, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, bm.ID, bm.BookID, bm.Locator, bm.ChapterIndex, bm.ChapterTitle, pNum, sPage, bm.Excerpt, bm.Percent, bm.CreatedAt); err != nil {
		return nil, err
	}
	return &bm, nil
}

func (s *Store) DeleteBookmark(ctx context.Context, bookID, bookmarkID string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM bookmarks WHERE id = ? AND book_id = ?`, bookmarkID, bookID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// Highlights
func (s *Store) ListHighlights(ctx context.Context, bookID string) ([]Highlight, error) {
	return s.listHighlightsInternal(ctx, bookID, "")
}

func (s *Store) listHighlightsInternal(ctx context.Context, bookID, scope string) ([]Highlight, error) {
	var rows *sql.Rows
	var err error
	if bookID != "" {
		rows, err = s.rdb.QueryContext(ctx, `
			SELECT id, book_id, chapter_index, cfi, chapter_title, page_number, percent, text, note, color, style, tags_json, pinned, created_at, updated_at
			FROM highlights WHERE book_id = ? ORDER BY created_at DESC`, bookID)
	} else {
		rows, err = s.rdb.QueryContext(ctx, `
			SELECT hl.id, hl.book_id, hl.chapter_index, hl.cfi, hl.chapter_title, hl.page_number, hl.percent, hl.text, hl.note, hl.color, hl.style, hl.tags_json, hl.pinned, hl.created_at, hl.updated_at
			FROM highlights hl
			JOIN books b ON b.id = hl.book_id
			WHERE b.hidden = ? AND b.trashed_at IS NULL
			ORDER BY hl.created_at DESC`, scopeHiddenFlag(scope))
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Highlight, 0)
	for rows.Next() {
		var h Highlight
		var tagsJSON string
		var pinnedInt int
		if err := rows.Scan(
			&h.ID, &h.BookID, &h.ChapterIndex, &h.Cfi, &h.ChapterTitle, &h.PageNumber, &h.Percent,
			&h.Text, &h.Note, &h.Color, &h.Style, &tagsJSON, &pinnedInt, &h.CreatedAt, &h.UpdatedAt,
		); err != nil {
			return nil, err
		}
		h.Color, h.Style = normalizeHighlightAppearance(h.Color, h.Style)
		h.Tags = unmarshalNoteTags(tagsJSON)
		h.Pinned = pinnedInt != 0
		out = append(out, h)
	}
	return out, rows.Err()
}

func (s *Store) SaveHighlight(ctx context.Context, bookID string, in HighlightInput) (*Highlight, error) {
	var exists int
	if err := s.db.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	text := strings.TrimSpace(in.Text)
	if text == "" {
		return nil, fmt.Errorf("%w: highlight text required", ErrInvalid)
	}
	color, style := normalizeHighlightAppearance(in.Color, in.Style)
	now := nowUTC()
	cfi := strings.TrimSpace(in.Cfi)
	pct := in.Percent
	if pct < 0 {
		pct = 0
	} else if pct > 100 {
		pct = 100
	}

	// Upsert if exact same bookId + cfi already exists
	if cfi != "" {
		var (
			existingID, createdAt, existingNote, existingTagsJSON string
			existingPinned                                        int
			existingPercent                                       float64
		)
		err := s.db.QueryRowContext(ctx, `
			SELECT id, created_at, note, tags_json, pinned, percent
			FROM highlights WHERE book_id = ? AND cfi = ?`, bookID, cfi).
			Scan(&existingID, &createdAt, &existingNote, &existingTagsJSON, &existingPinned, &existingPercent)
		if err == nil {
			note := strings.TrimSpace(in.Note)
			if note == "" {
				note = existingNote
			}
			tags := unmarshalNoteTags(existingTagsJSON)
			if in.Tags != nil {
				tags = normalizeNoteTags(in.Tags)
			}
			pinned := existingPinned != 0
			if in.Pinned != nil {
				pinned = *in.Pinned
			}
			if pct == 0 && existingPercent > 0 {
				pct = existingPercent
			}
			pinnedInt := 0
			if pinned {
				pinnedInt = 1
			}
			if _, err := s.db.ExecContext(ctx, `
				UPDATE highlights SET color = ?, style = ?, note = ?, percent = ?, tags_json = ?, pinned = ?, updated_at = ? WHERE id = ?`,
				color, style, note, pct, marshalNoteTags(tags), pinnedInt, now, existingID); err != nil {
				return nil, err
			}
			return &Highlight{
				ID:           existingID,
				BookID:       bookID,
				ChapterIndex: in.ChapterIndex,
				Cfi:          cfi,
				ChapterTitle: strings.TrimSpace(in.ChapterTitle),
				PageNumber:   max(1, in.PageNumber),
				Percent:      pct,
				Text:         text,
				Note:         note,
				Color:        color,
				Style:        style,
				Tags:         tags,
				Pinned:       pinned,
				CreatedAt:    createdAt,
				UpdatedAt:    now,
			}, nil
		}
	}

	tags := normalizeNoteTags(in.Tags)
	pinned := in.Pinned != nil && *in.Pinned
	pinnedInt := 0
	if pinned {
		pinnedInt = 1
	}

	h := Highlight{
		ID:           newID("hl", 12),
		BookID:       bookID,
		ChapterIndex: in.ChapterIndex,
		Cfi:          cfi,
		ChapterTitle: strings.TrimSpace(in.ChapterTitle),
		PageNumber:   max(1, in.PageNumber),
		Percent:      pct,
		Text:         text,
		Note:         strings.TrimSpace(in.Note),
		Color:        color,
		Style:        style,
		Tags:         tags,
		Pinned:       pinned,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO highlights (id, book_id, chapter_index, cfi, chapter_title, page_number, percent, text, note, color, style, tags_json, pinned, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, h.ID, h.BookID, h.ChapterIndex, h.Cfi, h.ChapterTitle, h.PageNumber, h.Percent, h.Text, h.Note, h.Color, h.Style, marshalNoteTags(h.Tags), pinnedInt, h.CreatedAt, h.UpdatedAt); err != nil {
		return nil, err
	}
	return &h, nil
}

func (s *Store) UpdateHighlight(ctx context.Context, bookID, highlightID string, patch HighlightPatch) (*Highlight, error) {
	var h Highlight
	var tagsJSON string
	var pinnedInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, book_id, chapter_index, cfi, chapter_title, page_number, percent, text, note, color, style, tags_json, pinned, created_at, updated_at
		FROM highlights WHERE id = ? AND book_id = ?`, highlightID, bookID).
		Scan(&h.ID, &h.BookID, &h.ChapterIndex, &h.Cfi, &h.ChapterTitle, &h.PageNumber, &h.Percent, &h.Text, &h.Note, &h.Color, &h.Style, &tagsJSON, &pinnedInt, &h.CreatedAt, &h.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	h.Color, h.Style = normalizeHighlightAppearance(h.Color, h.Style)
	h.Tags = unmarshalNoteTags(tagsJSON)
	h.Pinned = pinnedInt != 0

	if patch.Note != nil {
		h.Note = strings.TrimSpace(*patch.Note)
	}
	if patch.Color != nil {
		c := strings.TrimSpace(*patch.Color)
		if c == "underline" {
			h.Color = "red"
			if patch.Style == nil {
				h.Style = "underline"
			}
		} else if validHighlightColors[c] {
			h.Color = c
		}
	}
	if patch.Style != nil {
		st := strings.TrimSpace(*patch.Style)
		if validHighlightStyles[st] {
			h.Style = st
		}
	}
	if patch.Tags != nil {
		h.Tags = normalizeNoteTags(*patch.Tags)
	}
	if patch.Pinned != nil {
		h.Pinned = *patch.Pinned
	}
	h.UpdatedAt = nowUTC()
	nextPinned := 0
	if h.Pinned {
		nextPinned = 1
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE highlights SET note = ?, color = ?, style = ?, tags_json = ?, pinned = ?, updated_at = ? WHERE id = ?`,
		h.Note, h.Color, h.Style, marshalNoteTags(h.Tags), nextPinned, h.UpdatedAt, h.ID); err != nil {
		return nil, err
	}
	return &h, nil
}

func (s *Store) DeleteHighlight(ctx context.Context, bookID, highlightID string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM highlights WHERE id = ? AND book_id = ?`, highlightID, bookID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// Book Notes (standalone book summaries & chapter thoughts)
func (s *Store) ListBookNotes(ctx context.Context, bookID string) ([]BookNote, error) {
	return s.listBookNotesInternal(ctx, bookID, "")
}

func (s *Store) listBookNotesInternal(ctx context.Context, bookID, scope string) ([]BookNote, error) {
	var rows *sql.Rows
	var err error
	if bookID != "" {
		rows, err = s.rdb.QueryContext(ctx, `
			SELECT id, book_id, kind, chapter_index, chapter_title, title, content, tags_json, pinned, created_at, updated_at
			FROM book_notes WHERE book_id = ? ORDER BY updated_at DESC`, bookID)
	} else {
		rows, err = s.rdb.QueryContext(ctx, `
			SELECT bn.id, bn.book_id, bn.kind, bn.chapter_index, bn.chapter_title, bn.title, bn.content, bn.tags_json, bn.pinned, bn.created_at, bn.updated_at
			FROM book_notes bn
			JOIN books b ON b.id = bn.book_id
			WHERE b.hidden = ? AND b.trashed_at IS NULL
			ORDER BY bn.updated_at DESC`, scopeHiddenFlag(scope))
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]BookNote, 0)
	for rows.Next() {
		var n BookNote
		var tagsJSON string
		var pinnedInt int
		if err := rows.Scan(
			&n.ID, &n.BookID, &n.Kind, &n.ChapterIndex, &n.ChapterTitle, &n.Title, &n.Content,
			&tagsJSON, &pinnedInt, &n.CreatedAt, &n.UpdatedAt,
		); err != nil {
			return nil, err
		}
		if !validBookNoteKinds[n.Kind] {
			n.Kind = "chapter"
		}
		n.Tags = unmarshalNoteTags(tagsJSON)
		n.Pinned = pinnedInt != 0
		out = append(out, n)
	}
	return out, rows.Err()
}

func (s *Store) CreateBookNote(ctx context.Context, bookID string, in BookNoteInput) (*BookNote, error) {
	var exists int
	if err := s.db.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, bookID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	content := strings.TrimSpace(in.Content)
	if content == "" {
		return nil, fmt.Errorf("%w: note content required", ErrInvalid)
	}
	kind := strings.TrimSpace(in.Kind)
	if !validBookNoteKinds[kind] {
		kind = "chapter"
	}
	chIdx := max(0, in.ChapterIndex)
	chTitle := strings.TrimSpace(in.ChapterTitle)
	if kind == "book" {
		chIdx = 0
		chTitle = ""
	}
	now := nowUTC()
	tags := normalizeNoteTags(in.Tags)
	pinnedInt := 0
	if in.Pinned {
		pinnedInt = 1
	}
	n := BookNote{
		ID:           newID("bn", 12),
		BookID:       bookID,
		Kind:         kind,
		ChapterIndex: chIdx,
		ChapterTitle: chTitle,
		Title:        strings.TrimSpace(in.Title),
		Content:      content,
		Tags:         tags,
		Pinned:       in.Pinned,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO book_notes (id, book_id, kind, chapter_index, chapter_title, title, content, tags_json, pinned, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, n.ID, n.BookID, n.Kind, n.ChapterIndex, n.ChapterTitle, n.Title, n.Content, marshalNoteTags(n.Tags), pinnedInt, n.CreatedAt, n.UpdatedAt); err != nil {
		return nil, err
	}
	return &n, nil
}

func (s *Store) UpdateBookNote(ctx context.Context, bookID, noteID string, patch BookNotePatch) (*BookNote, error) {
	var n BookNote
	var tagsJSON string
	var pinnedInt int
	err := s.db.QueryRowContext(ctx, `
		SELECT id, book_id, kind, chapter_index, chapter_title, title, content, tags_json, pinned, created_at, updated_at
		FROM book_notes WHERE id = ? AND book_id = ?`, noteID, bookID).
		Scan(&n.ID, &n.BookID, &n.Kind, &n.ChapterIndex, &n.ChapterTitle, &n.Title, &n.Content, &tagsJSON, &pinnedInt, &n.CreatedAt, &n.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	n.Tags = unmarshalNoteTags(tagsJSON)
	n.Pinned = pinnedInt != 0

	if patch.Title != nil {
		n.Title = strings.TrimSpace(*patch.Title)
	}
	if patch.Content != nil {
		c := strings.TrimSpace(*patch.Content)
		if c == "" {
			return nil, fmt.Errorf("%w: note content required", ErrInvalid)
		}
		n.Content = c
	}
	if n.Kind != "book" {
		if patch.ChapterIndex != nil {
			n.ChapterIndex = max(0, *patch.ChapterIndex)
		}
		if patch.ChapterTitle != nil {
			n.ChapterTitle = strings.TrimSpace(*patch.ChapterTitle)
		}
	}
	if patch.Tags != nil {
		n.Tags = normalizeNoteTags(*patch.Tags)
	}
	if patch.Pinned != nil {
		n.Pinned = *patch.Pinned
	}
	n.UpdatedAt = nowUTC()
	nextPinned := 0
	if n.Pinned {
		nextPinned = 1
	}
	if _, err := s.db.ExecContext(ctx, `
		UPDATE book_notes SET title = ?, content = ?, chapter_index = ?, chapter_title = ?, tags_json = ?, pinned = ?, updated_at = ? WHERE id = ?`,
		n.Title, n.Content, n.ChapterIndex, n.ChapterTitle, marshalNoteTags(n.Tags), nextPinned, n.UpdatedAt, n.ID); err != nil {
		return nil, err
	}
	return &n, nil
}

func (s *Store) DeleteBookNote(ctx context.Context, bookID, noteID string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM book_notes WHERE id = ? AND book_id = ?`, noteID, bookID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// Full-text search inside a book: FTS5 trigram for >= 3 runes when index_status='ready',
// with transparent LIKE fallback on book_chapters for short queries (< 3 runes) or while indexing.
func (s *Store) SearchBook(ctx context.Context, bookID, query string) ([]SearchMatch, error) {
	return s.SearchBookScoped(ctx, bookID, query, nil, nil)
}

// SearchBookScoped searches inside a book optionally bounded to [fromChapter, toChapter].
func (s *Store) SearchBookScoped(ctx context.Context, bookID, query string, fromChapter, toChapter *int) ([]SearchMatch, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return []SearchMatch{}, nil
	}
	var indexStatus string
	if err := s.rdb.QueryRowContext(ctx, `SELECT index_status FROM books WHERE id = ?`, bookID).Scan(&indexStatus); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}

	rangeConds := ""
	rangeArgs := make([]any, 0, 2)
	if fromChapter != nil {
		rangeConds += " AND chapter_index >= ?"
		rangeArgs = append(rangeArgs, *fromChapter)
	}
	if toChapter != nil {
		rangeConds += " AND chapter_index <= ?"
		rangeArgs = append(rangeArgs, *toChapter)
	}

	matches := make([]SearchMatch, 0)
	if indexStatus == "ready" && utf8.RuneCountInString(q) >= 3 {
		// Quote query for literal FTS5 phrase matching
		escaped := `"` + strings.ReplaceAll(q, `"`, `""`) + `"`
		ftsArgs := append([]any{bookID, escaped}, rangeArgs...)
		rows, err := s.rdb.QueryContext(ctx, `
			SELECT chapter_index, title, snippet(book_fts, 3, '', '', '…', 20)
			FROM book_fts
			WHERE book_id = ? AND book_fts MATCH ?`+rangeConds+`
			ORDER BY chapter_index ASC
			LIMIT 80
		`, ftsArgs...)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var m SearchMatch
				if err := rows.Scan(&m.ChapterIndex, &m.ChapterTitle, &m.Snippet); err == nil {
					matches = append(matches, m)
				}
			}
			return matches, nil
		}
	}

	// Short query (< 3 runes) or FTS fallback: LIKE scan on book_chapters
	likeArg := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q) + "%"
	likeArgs := append([]any{bookID, likeArg, likeArg}, rangeArgs...)
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT chapter_index, title, content
		FROM book_chapters
		WHERE book_id = ? AND (content LIKE ? ESCAPE '\' OR title LIKE ? ESCAPE '\')`+rangeConds+`
		ORDER BY chapter_index ASC
		LIMIT 80
	`, likeArgs...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	lowerQ := strings.ToLower(q)
	for rows.Next() {
		var idx int
		var title, content string
		if err := rows.Scan(&idx, &title, &content); err != nil {
			continue
		}
		snippet := extractSnippet(content, lowerQ)
		if snippet == "" {
			snippet = title
		}
		matches = append(matches, SearchMatch{
			ChapterIndex: idx,
			ChapterTitle: title,
			Snippet:      snippet,
		})
	}
	return matches, nil
}

func extractSnippet(content, lowerQuery string) string {
	lower := strings.ToLower(content)
	byteIdx := strings.Index(lower, lowerQuery)
	if byteIdx < 0 {
		return ""
	}
	runes := []rune(content)
	runePos := utf8.RuneCountInString(content[:byteIdx])
	qLen := utf8.RuneCountInString(lowerQuery)
	start := max(0, runePos-24)
	end := min(len(runes), runePos+qLen+40)
	prefix := ""
	suffix := ""
	if start > 0 {
		prefix = "…"
	}
	if end < len(runes) {
		suffix = "…"
	}
	return prefix + strings.ReplaceAll(string(runes[start:end]), "\n", " ") + suffix
}

// Reading sessions & statistics
func (s *Store) RecordSession(ctx context.Context, in SessionInput) error {
	if strings.TrimSpace(in.ID) == "" || len(in.ID) > 128 {
		return fmt.Errorf("%w: session id required", ErrInvalid)
	}
	if in.ActiveSeconds < 0 || in.ActiveSeconds > 86400 {
		return fmt.Errorf("%w: invalid activeSeconds", ErrInvalid)
	}
	var exists int
	if err := s.db.QueryRowContext(ctx, `SELECT 1 FROM books WHERE id = ?`, in.BookID).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	now := nowUTC()
	started := in.StartedAt
	if started == "" {
		started = now
	}
	ended := in.EndedAt
	if ended == "" {
		ended = now
	}
	completed := 0
	if in.Completed {
		completed = 1
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO reading_sessions (id, book_id, started_at, ended_at, active_seconds, completed, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			ended_at = excluded.ended_at,
			active_seconds = MAX(reading_sessions.active_seconds, excluded.active_seconds),
			completed = MAX(reading_sessions.completed, excluded.completed),
			updated_at = excluded.updated_at
	`, in.ID, in.BookID, started, ended, in.ActiveSeconds, completed, now)
	return err
}

var weekdayLabels = [7]string{"周日", "周一", "周二", "周三", "周四", "周五", "周六"}

func (s *Store) DailyStats(ctx context.Context, days int, scope string) ([]DailyStat, error) {
	if days <= 0 {
		days = 7
	}
	hiddenFlag := scopeHiddenFlag(scope)
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	nowLocal := time.Now().In(loc)
	todayStart := time.Date(nowLocal.Year(), nowLocal.Month(), nowLocal.Day(), 0, 0, 0, 0, loc)
	startDay := todayStart.AddDate(0, 0, -(days - 1))

	type dayAgg struct {
		secs    int
		bookSet map[string]bool
	}
	buckets := make(map[string]*dayAgg, days)
	order := make([]string, 0, days)
	labels := make(map[string]string, days)
	for i := 0; i < days; i++ {
		d := startDay.AddDate(0, 0, i)
		key := d.Format("2006-01-02")
		order = append(order, key)
		buckets[key] = &dayAgg{bookSet: map[string]bool{}}
		if i == days-1 {
			labels[key] = "今天"
		} else if days <= 7 {
			labels[key] = weekdayLabels[d.Weekday()]
		} else {
			labels[key] = d.Format("01/02")
		}
	}

	sinceUTC := startDay.Add(-24 * time.Hour).UTC().Format(time.RFC3339)
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT rs.book_id, rs.ended_at, rs.active_seconds
		FROM reading_sessions rs
		JOIN books b ON b.id = rs.book_id
		WHERE rs.ended_at >= ? AND b.hidden = ?
	`, sinceUTC, hiddenFlag)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var bid, endedAt string
		var secs int
		if err := rows.Scan(&bid, &endedAt, &secs); err != nil {
			continue
		}
		t, err := time.Parse(time.RFC3339, endedAt)
		if err != nil {
			continue
		}
		key := t.In(loc).Format("2006-01-02")
		if agg := buckets[key]; agg != nil {
			agg.secs += secs
			if secs > 0 {
				agg.bookSet[bid] = true
			}
		}
	}

	out := make([]DailyStat, 0, days)
	for _, key := range order {
		agg := buckets[key]
		bookIDs := make([]string, 0, len(agg.bookSet))
		for bid := range agg.bookSet {
			bookIDs = append(bookIDs, bid)
		}
		sort.Strings(bookIDs)
		mins := 0
		if agg.secs > 0 {
			mins = max(1, int(math.Round(float64(agg.secs)/60.0)))
		}
		out = append(out, DailyStat{
			Date:    key,
			Label:   labels[key],
			Minutes: mins,
			BookIDs: bookIDs,
		})
	}
	return out, nil
}

func (s *Store) AnnualGoal(ctx context.Context) int {
	var raw string
	if err := s.rdb.QueryRowContext(ctx, `SELECT value FROM kv_settings WHERE key = 'annual_goal'`).Scan(&raw); err == nil {
		var g int
		if _, err := fmt.Sscanf(raw, "%d", &g); err == nil && g >= 1 && g <= 365 {
			return g
		}
	}
	return 24
}

func (s *Store) SetAnnualGoal(ctx context.Context, goal int) error {
	if goal < 1 || goal > 365 {
		return fmt.Errorf("%w: annual goal must be 1..365", ErrInvalid)
	}
	_, err := s.db.ExecContext(ctx, `
		INSERT INTO kv_settings (key, value, updated_at) VALUES ('annual_goal', ?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
	`, fmt.Sprintf("%d", goal), nowUTC())
	return err
}

func (s *Store) StatsSummary(ctx context.Context, rng, scope string) (map[string]any, error) {
	days := 7
	switch rng {
	case "30d":
		days = 30
	case "all":
		days = 90
	}
	hiddenFlag := scopeHiddenFlag(scope)
	daily, err := s.DailyStats(ctx, days, scope)
	if err != nil {
		return nil, err
	}
	var totalSeconds int
	_ = s.rdb.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(rs.active_seconds), 0)
		FROM reading_sessions rs
		JOIN books b ON b.id = rs.book_id
		WHERE b.hidden = ?`, hiddenFlag).Scan(&totalSeconds)
	var finishedCount int
	_ = s.rdb.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM books
		WHERE trashed_at IS NULL AND shelf_status = 'finished' AND hidden = ?`, hiddenFlag).Scan(&finishedCount)

	bookTotals := map[string]int{}
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT rs.book_id, COALESCE(SUM(rs.active_seconds), 0)
		FROM reading_sessions rs
		JOIN books b ON b.id = rs.book_id
		WHERE b.hidden = ?
		GROUP BY rs.book_id`, hiddenFlag)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var bid string
			var secs int
			if err := rows.Scan(&bid, &secs); err == nil {
				bookTotals[bid] = secs
			}
		}
	}
	return map[string]any{
		"range":         rng,
		"dailyStats":    daily,
		"totalSeconds":  totalSeconds,
		"finishedCount": finishedCount,
		"annualGoal":    s.AnnualGoal(ctx),
		"bookTotals":    bookTotals,
	}, nil
}

// Resumable chunked uploads
func (s *Store) ListUploads(ctx context.Context, scope string) ([]Upload, error) {
	rows, err := s.rdb.QueryContext(ctx, `
		SELECT id, sha256, filename, format, total_size, uploaded_offset, status, scope, created_at, updated_at
		FROM uploads WHERE status = 'uploading' AND scope = ? ORDER BY created_at DESC`, NormalizeScope(scope))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Upload, 0)
	for rows.Next() {
		var u Upload
		if err := rows.Scan(&u.ID, &u.SHA256, &u.Filename, &u.Format, &u.TotalSize, &u.UploadedOffset, &u.Status, &u.Scope, &u.CreatedAt, &u.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func (s *Store) StartUpload(ctx context.Context, sha, filename string, totalSize int64, scope string) (*Upload, *Book, bool, error) {
	scope = NormalizeScope(scope)
	sha = strings.ToLower(strings.TrimSpace(sha))
	if !isValidSHA256(sha) {
		return nil, nil, false, fmt.Errorf("%w: valid 64-hex sha256 required", ErrInvalid)
	}
	filename = filepath.Base(strings.TrimSpace(filename))
	if filename == "" || filename == "." || filename == "/" {
		return nil, nil, false, fmt.Errorf("%w: filename required", ErrInvalid)
	}
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(filename), "."))
	if !validFormats[ext] {
		return nil, nil, false, fmt.Errorf("%w: unsupported format %q", ErrInvalid, ext)
	}
	if totalSize <= 0 || totalSize > MaxBookBytes {
		return nil, nil, false, fmt.Errorf("%w: invalid totalSize", ErrInvalid)
	}

	// Global SHA-256 deduplication across both scopes without altering existing hidden or trash state
	var existingID string
	err := s.db.QueryRowContext(ctx, `SELECT id FROM books WHERE sha256 = ?`, sha).Scan(&existingID)
	if err == nil {
		bk, err := s.GetBook(ctx, existingID)
		if err != nil {
			return nil, nil, false, err
		}
		return nil, bk, true, nil
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, nil, false, err
	}

	// Resume existing incomplete upload for same SHA-256 & size if present, preserving its initiating scope
	var existing Upload
	err = s.db.QueryRowContext(ctx, `
		SELECT id, sha256, filename, format, total_size, uploaded_offset, status, scope, created_at, updated_at
		FROM uploads WHERE sha256 = ? AND total_size = ? AND status = 'uploading'
		ORDER BY created_at DESC LIMIT 1`, sha, totalSize).
		Scan(&existing.ID, &existing.SHA256, &existing.Filename, &existing.Format, &existing.TotalSize, &existing.UploadedOffset, &existing.Status, &existing.Scope, &existing.CreatedAt, &existing.UpdatedAt)
	if err == nil {
		partPath := s.uploadPartPath(existing.ID)
		if st, statErr := os.Stat(partPath); statErr == nil && st.Size() >= existing.UploadedOffset {
			return &existing, nil, false, nil
		}
		// Part file missing; reset offset cleanly
		existing.UploadedOffset = 0
		_, _ = s.db.ExecContext(ctx, `UPDATE uploads SET uploaded_offset = 0, updated_at = ? WHERE id = ?`, nowUTC(), existing.ID)
		return &existing, nil, false, nil
	}

	now := nowUTC()
	u := Upload{
		ID:             newID("u", 16),
		SHA256:         sha,
		Filename:       filename,
		Format:         ext,
		TotalSize:      totalSize,
		UploadedOffset: 0,
		Status:         "uploading",
		Scope:          scope,
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO uploads (id, sha256, filename, format, total_size, uploaded_offset, status, scope, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 0, 'uploading', ?, ?, ?)
	`, u.ID, u.SHA256, u.Filename, u.Format, u.TotalSize, u.Scope, u.CreatedAt, u.UpdatedAt); err != nil {
		return nil, nil, false, err
	}
	f, err := os.OpenFile(s.uploadPartPath(u.ID), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID)
		return nil, nil, false, err
	}
	f.Close()
	return &u, nil, false, nil
}

func (s *Store) AppendUpload(ctx context.Context, id string, offset int64, body io.Reader) (*Upload, error) {
	var u Upload
	err := s.db.QueryRowContext(ctx, `
		SELECT id, sha256, filename, format, total_size, uploaded_offset, status, scope, created_at, updated_at
		FROM uploads WHERE id = ?`, id).
		Scan(&u.ID, &u.SHA256, &u.Filename, &u.Format, &u.TotalSize, &u.UploadedOffset, &u.Status, &u.Scope, &u.CreatedAt, &u.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if u.Status != "uploading" {
		return nil, fmt.Errorf("%w: upload is not active", ErrConflict)
	}
	if offset != u.UploadedOffset {
		return nil, fmt.Errorf("%w: offset mismatch (expected %d, got %d)", ErrConflict, u.UploadedOffset, offset)
	}

	partPath := s.uploadPartPath(u.ID)
	f, err := os.OpenFile(partPath, os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	if _, err := f.Seek(offset, io.SeekStart); err != nil {
		return nil, err
	}
	n, err := io.Copy(f, io.LimitReader(body, MaxChunkBytes+1))
	if err != nil {
		return nil, err
	}
	if n > MaxChunkBytes {
		_ = f.Truncate(offset)
		return nil, fmt.Errorf("%w: chunk exceeds 32 MiB limit", ErrInvalid)
	}
	if offset+n > u.TotalSize {
		_ = f.Truncate(offset)
		return nil, fmt.Errorf("%w: upload exceeds declared totalSize", ErrInvalid)
	}
	if err := f.Sync(); err != nil {
		return nil, err
	}

	u.UploadedOffset = offset + n
	u.UpdatedAt = nowUTC()
	if _, err := s.db.ExecContext(ctx, `UPDATE uploads SET uploaded_offset = ?, updated_at = ? WHERE id = ?`, u.UploadedOffset, u.UpdatedAt, u.ID); err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) CompleteUpload(ctx context.Context, id string) (*Book, bool, error) {
	return s.CompleteUploadWithOptions(ctx, id, CompleteUploadOptions{})
}

func (s *Store) CompleteUploadWithOptions(ctx context.Context, id string, opts CompleteUploadOptions) (*Book, bool, error) {
	var u Upload
	err := s.db.QueryRowContext(ctx, `
		SELECT id, sha256, filename, format, total_size, uploaded_offset, status, scope, created_at, updated_at
		FROM uploads WHERE id = ?`, id).
		Scan(&u.ID, &u.SHA256, &u.Filename, &u.Format, &u.TotalSize, &u.UploadedOffset, &u.Status, &u.Scope, &u.CreatedAt, &u.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, ErrNotFound
	}
	if err != nil {
		return nil, false, err
	}
	if u.Status != "uploading" {
		return nil, false, fmt.Errorf("%w: upload already finalized", ErrConflict)
	}
	if u.UploadedOffset != u.TotalSize {
		return nil, false, fmt.Errorf("%w: incomplete upload (%d/%d bytes)", ErrConflict, u.UploadedOffset, u.TotalSize)
	}

	partPath := s.uploadPartPath(u.ID)
	actualSize, actualSHA, err := hashFile(partPath)
	if err != nil {
		return nil, false, err
	}
	if actualSize != u.TotalSize || actualSHA != u.SHA256 {
		return nil, false, fmt.Errorf("%w: file integrity verification failed", ErrInvalid)
	}

	replaceID := strings.TrimSpace(opts.ReplaceBookID)
	if replaceID != "" {
		return s.completeReplaceUpload(ctx, u, partPath, replaceID, opts)
	}

	// Check concurrent duplicate upload
	var existingID string
	if err := s.db.QueryRowContext(ctx, `SELECT id FROM books WHERE sha256 = ?`, u.SHA256).Scan(&existingID); err == nil {
		_ = os.Remove(partPath)
		_, _ = s.db.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID)
		bk, err := s.GetBook(ctx, existingID)
		return bk, true, err
	}

	// Atomically move immutable original into originals/<sha[:2]>/<sha>.<format>
	origDst := s.OriginalPath(u.SHA256, u.Format)
	if err := os.MkdirAll(filepath.Dir(origDst), 0o700); err != nil {
		return nil, false, err
	}
	createdNewOrig := false
	if _, err := os.Stat(origDst); err != nil {
		if err := os.Rename(partPath, origDst); err != nil {
			return nil, false, err
		}
		_ = os.Chmod(origDst, 0o400) // immutable original
		createdNewOrig = true
	} else {
		_ = os.Remove(partPath)
	}

	// Parse metadata, cover, TOC, chapters & FTS
	parsed, err := ingest.ParseBook(origDst, u.Format, u.Filename)
	if err != nil {
		if createdNewOrig {
			_ = os.Remove(origDst)
		}
		_, _ = s.db.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID)
		return nil, false, fmt.Errorf("%w: %v", ErrInvalid, err)
	}

	bookID := newID("b", 16)
	coverSource := "none"
	coverRel := ""
	if len(parsed.CoverJPEG) > 0 {
		csum := sha256.Sum256(parsed.CoverJPEG)
		coverRel = fmt.Sprintf("%s_%s.jpg", bookID, hex.EncodeToString(csum[:4]))
		if err := writeAtomic(filepath.Join(s.dataDir, "derived", coverRel), parsed.CoverJPEG, 0o600); err == nil {
			coverSource = "embedded"
		} else {
			coverRel = ""
		}
	}

	palJSON, _ := json.Marshal(parsed.CoverPalette)
	tocJSON := "[]"
	if len(parsed.TOC) > 0 {
		if b, err := json.Marshal(parsed.TOC); err == nil {
			tocJSON = string(b)
		}
	}

	cleanupNewFiles := func() {
		if createdNewOrig {
			_ = os.Remove(origDst)
		}
		if coverRel != "" {
			if p := s.CoverFilePath(coverRel); p != "" {
				_ = os.Remove(p)
			}
		}
	}

	syncFTS := shouldIndexFTSSync(parsed.Chapters)
	indexStatus := "ready"
	if !syncFTS {
		indexStatus = "indexing"
	}

	now := nowUTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		cleanupNewFiles()
		return nil, false, err
	}
	defer tx.Rollback()

	var seriesArg, pubArg, dateArg, langArg, coverPathArg any
	if parsed.Series != "" {
		seriesArg = parsed.Series
	}
	var seriesIdxArg any
	if parsed.SeriesIndex != nil {
		seriesIdxArg = *parsed.SeriesIndex
	}
	if parsed.Publisher != "" {
		pubArg = parsed.Publisher
	}
	if parsed.PublishedDate != "" {
		dateArg = parsed.PublishedDate
	}
	if parsed.Language != "" {
		langArg = parsed.Language
	}
	if coverRel != "" {
		coverPathArg = coverRel
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO books (
			id, sha256, format, original_filename, file_size,
			title, author, series, series_index, publisher, published_date, language,
			description, shelf_status, hidden, cover_source, cover_path, cover_palette,
			page_count, word_count, volume_count, chapter_count, toc_json, index_status, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		bookID, u.SHA256, u.Format, u.Filename, u.TotalSize,
		parsed.Title, parsed.Author, seriesArg, seriesIdxArg, pubArg, dateArg, langArg,
		parsed.Description, scopeHiddenFlag(u.Scope), coverSource, coverPathArg, string(palJSON),
		parsed.PageCount, parsed.WordCount, parsed.VolumeCount, parsed.ChapterCount, tocJSON, indexStatus, now, now,
	); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	if len(parsed.Tags) > 0 {
		if err := replaceBookTagsTx(ctx, tx, bookID, parsed.Tags); err != nil {
			cleanupNewFiles()
			return nil, false, err
		}
	}

	if err := insertBookChaptersTx(ctx, tx, bookID, parsed.Chapters, syncFTS); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	bk, err := s.getBookWith(ctx, tx, bookID, "", true)
	if err != nil {
		cleanupNewFiles()
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	if !syncFTS {
		s.enqueueFTSIndex(bookID)
	}
	return bk, false, nil
}

func (s *Store) completeReplaceUpload(ctx context.Context, u Upload, partPath, replaceID string, opts CompleteUploadOptions) (*Book, bool, error) {
	var (
		oldSHA, oldFormat, oldCoverSource, oldCoverPalette string
		oldCoverPath, oldTrashedAt                         sql.NullString
	)
	err := s.db.QueryRowContext(ctx, `
		SELECT sha256, format, cover_source, cover_path, cover_palette, trashed_at
		FROM books WHERE id = ?`, replaceID).
		Scan(&oldSHA, &oldFormat, &oldCoverSource, &oldCoverPath, &oldCoverPalette, &oldTrashedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, ErrNotFound
	}
	if err != nil {
		return nil, false, err
	}
	if oldTrashedAt.Valid && oldTrashedAt.String != "" {
		return nil, false, fmt.Errorf("%w: cannot replace a trashed book", ErrConflict)
	}

	if oldSHA == u.SHA256 {
		_ = os.Remove(partPath)
		_, _ = s.db.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID)
		bk, err := s.GetBook(ctx, replaceID)
		return bk, true, err
	}

	var conflictID string
	if err := s.db.QueryRowContext(ctx, `SELECT id FROM books WHERE sha256 = ? AND id <> ?`, u.SHA256, replaceID).Scan(&conflictID); err == nil {
		return nil, false, fmt.Errorf("%w: file already exists in library as %s", ErrConflict, conflictID)
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}

	// Atomically store the new immutable original under its own SHA-256 path
	origDst := s.OriginalPath(u.SHA256, u.Format)
	if err := os.MkdirAll(filepath.Dir(origDst), 0o700); err != nil {
		return nil, false, err
	}
	createdNewOrig := false
	if _, err := os.Stat(origDst); err != nil {
		if err := os.Rename(partPath, origDst); err != nil {
			return nil, false, err
		}
		_ = os.Chmod(origDst, 0o400)
		createdNewOrig = true
	} else {
		_ = os.Remove(partPath)
	}

	parsed, err := ingest.ParseBook(origDst, u.Format, u.Filename)
	if err != nil {
		if createdNewOrig {
			_ = os.Remove(origDst)
		}
		_, _ = s.db.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID)
		return nil, false, fmt.Errorf("%w: %v", ErrInvalid, err)
	}

	newCoverSource := "none"
	newCoverRel := ""
	wroteNewCover := false
	palJSON, _ := json.Marshal(parsed.CoverPalette)
	newPalJSON := string(palJSON)

	hasOldCustomCover := oldCoverSource == "custom" && oldCoverPath.Valid && oldCoverPath.String != ""
	if opts.PreserveCustomCover && hasOldCustomCover {
		newCoverSource = "custom"
		newCoverRel = oldCoverPath.String
		if oldCoverPalette != "" {
			newPalJSON = oldCoverPalette
		}
	} else if len(parsed.CoverJPEG) > 0 {
		csum := sha256.Sum256(parsed.CoverJPEG)
		candidate := fmt.Sprintf("%s_%s.jpg", replaceID, hex.EncodeToString(csum[:4]))
		if err := writeAtomic(filepath.Join(s.dataDir, "derived", candidate), parsed.CoverJPEG, 0o600); err == nil {
			newCoverSource = "embedded"
			newCoverRel = candidate
			wroteNewCover = candidate != oldCoverPath.String
		}
	} else if hasOldCustomCover {
		newCoverSource = "custom"
		newCoverRel = oldCoverPath.String
		if oldCoverPalette != "" {
			newPalJSON = oldCoverPalette
		}
	}

	cleanupNewFiles := func() {
		if createdNewOrig {
			_ = os.Remove(origDst)
		}
		if wroteNewCover && newCoverRel != "" {
			if p := s.CoverFilePath(newCoverRel); p != "" {
				_ = os.Remove(p)
			}
		}
	}

	tocJSON := "[]"
	if len(parsed.TOC) > 0 {
		if b, err := json.Marshal(parsed.TOC); err == nil {
			tocJSON = string(b)
		}
	}

	now := nowUTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		cleanupNewFiles()
		return nil, false, err
	}
	defer tx.Rollback()

	var seriesArg, pubArg, dateArg, langArg, coverPathArg any
	if parsed.Series != "" {
		seriesArg = parsed.Series
	}
	var seriesIdxArg any
	if parsed.SeriesIndex != nil {
		seriesIdxArg = *parsed.SeriesIndex
	}
	if parsed.Publisher != "" {
		pubArg = parsed.Publisher
	}
	if parsed.PublishedDate != "" {
		dateArg = parsed.PublishedDate
	}
	if parsed.Language != "" {
		langArg = parsed.Language
	}
	if newCoverRel != "" {
		coverPathArg = newCoverRel
	}

	syncFTS := shouldIndexFTSSync(parsed.Chapters)
	indexStatus := "ready"
	if !syncFTS {
		indexStatus = "indexing"
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE books SET
			sha256 = ?, format = ?, original_filename = ?, file_size = ?,
			title = ?, author = ?, series = ?, series_index = ?, publisher = ?,
			published_date = ?, language = ?, description = ?,
			cover_source = ?, cover_path = ?, cover_palette = ?,
			page_count = ?, word_count = ?, volume_count = ?, chapter_count = ?, toc_json = ?,
			index_status = ?, index_error = NULL, updated_at = ?
		WHERE id = ?
	`,
		u.SHA256, u.Format, u.Filename, u.TotalSize,
		parsed.Title, parsed.Author, seriesArg, seriesIdxArg, pubArg,
		dateArg, langArg, parsed.Description,
		newCoverSource, coverPathArg, newPalJSON,
		parsed.PageCount, parsed.WordCount, parsed.VolumeCount, parsed.ChapterCount, tocJSON, indexStatus, now, replaceID,
	); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	if !opts.PreserveTags && len(parsed.Tags) > 0 {
		if err := replaceBookTagsTx(ctx, tx, replaceID, parsed.Tags); err != nil {
			cleanupNewFiles()
			return nil, false, err
		}
		_, _ = tx.ExecContext(ctx, `DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM book_tags)`)
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM book_chapters WHERE book_id = ?`, replaceID); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM book_fts WHERE book_id = ?`, replaceID); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}
	if err := insertBookChaptersTx(ctx, tx, replaceID, parsed.Chapters, syncFTS); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM uploads WHERE id = ?`, u.ID); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	oldSHARefs := 1
	if oldSHA != u.SHA256 {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM books WHERE sha256 = ?`, oldSHA).Scan(&oldSHARefs); err != nil {
			oldSHARefs = 1
		}
	}

	bk, err := s.getBookWith(ctx, tx, replaceID, "", true)
	if err != nil {
		cleanupNewFiles()
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		cleanupNewFiles()
		return nil, false, err
	}

	// Clean up unreferenced old original and old derived cover after commit
	if oldSHA != u.SHA256 && oldSHARefs == 0 {
		_ = os.Remove(s.OriginalPath(oldSHA, oldFormat))
	}
	if oldCoverPath.Valid && oldCoverPath.String != "" && oldCoverPath.String != newCoverRel {
		if p := s.CoverFilePath(oldCoverPath.String); p != "" {
			_ = os.Remove(p)
		}
	}

	if !syncFTS {
		s.enqueueFTSIndex(replaceID)
	}
	return bk, false, nil
}

func shouldIndexFTSSync(chapters []ingest.ChapterData) bool {
	total := 0
	for _, ch := range chapters {
		total += len(ch.Title) + len(ch.Content)
		if total > syncFTSMaxBytes {
			return false
		}
	}
	return true
}

func insertBookChaptersTx(ctx context.Context, tx *sql.Tx, bookID string, chapters []ingest.ChapterData, includeFTS bool) error {
	if len(chapters) == 0 {
		return nil
	}
	chStmt, err := tx.PrepareContext(ctx, `INSERT INTO book_chapters (book_id, chapter_index, title, content) VALUES (?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer chStmt.Close()
	var ftsStmt *sql.Stmt
	if includeFTS {
		ftsStmt, err = tx.PrepareContext(ctx, `INSERT INTO book_fts (book_id, chapter_index, title, content) VALUES (?, ?, ?, ?)`)
		if err != nil {
			return err
		}
		defer ftsStmt.Close()
	}
	for _, ch := range chapters {
		if _, err := chStmt.ExecContext(ctx, bookID, ch.Index, ch.Title, ch.Content); err != nil {
			return err
		}
		if ftsStmt != nil {
			if _, err := ftsStmt.ExecContext(ctx, bookID, ch.Index, ch.Title, ch.Content); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) enqueueFTSIndex(bookID string) {
	if bookID == "" || s.indexWake == nil {
		return
	}
	s.indexMu.Lock()
	if _, exists := s.indexSet[bookID]; !exists {
		s.indexSet[bookID] = struct{}{}
		s.indexQueue = append(s.indexQueue, bookID)
	}
	s.indexMu.Unlock()
	select {
	case s.indexWake <- struct{}{}:
	default:
	}
}

func (s *Store) popFTSIndex() (string, bool) {
	s.indexMu.Lock()
	defer s.indexMu.Unlock()
	if len(s.indexQueue) == 0 {
		return "", false
	}
	bookID := s.indexQueue[0]
	s.indexQueue = s.indexQueue[1:]
	delete(s.indexSet, bookID)
	return bookID, true
}

func (s *Store) runFTSIndexer() {
	defer close(s.bgDone)

	// Recover any books whose background FTS indexing was interrupted before restart.
	if rows, err := s.db.QueryContext(s.bgCtx, `SELECT id FROM books WHERE index_status IN ('pending', 'indexing') ORDER BY created_at ASC`); err == nil {
		var pending []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err == nil {
				pending = append(pending, id)
			}
		}
		rows.Close()
		for _, id := range pending {
			s.enqueueFTSIndex(id)
		}
	} else if !errors.Is(err, context.Canceled) {
		log.Printf("background FTS recovery scan error: %v", err)
	}

	for {
		bookID, ok := s.popFTSIndex()
		if !ok {
			select {
			case <-s.bgCtx.Done():
				return
			case <-s.indexWake:
				continue
			}
		}
		if s.bgCtx.Err() != nil {
			return
		}
		if err := s.indexBookFTS(s.bgCtx, bookID); err != nil && !errors.Is(err, context.Canceled) {
			log.Printf("background FTS index error for %s: %v", bookID, err)
		}
	}
}

func (s *Store) indexBookFTS(ctx context.Context, bookID string) error {
	expectedSHA, ok, err := s.prepareBookFTS(ctx, bookID)
	if err != nil || !ok {
		return err
	}

	hasCursor := false
	lastChapterIdx := 0
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		done, err := s.indexBookFTSBatch(ctx, bookID, expectedSHA, &hasCursor, &lastChapterIdx)
		if err != nil {
			if !errors.Is(err, context.Canceled) {
				markCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				_, _ = s.db.ExecContext(markCtx, `
					UPDATE books SET index_status = 'error', index_error = ?
					WHERE id = ? AND sha256 = ? AND index_status = 'indexing'
				`, err.Error(), bookID, expectedSHA)
				cancel()
			}
			return err
		}
		if done {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(ftsBatchYieldDuration):
		}
	}
}

func (s *Store) prepareBookFTS(ctx context.Context, bookID string) (string, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return "", false, err
	}
	defer tx.Rollback()

	var sha, status string
	err = tx.QueryRowContext(ctx, `SELECT sha256, index_status FROM books WHERE id = ?`, bookID).Scan(&sha, &status)
	if errors.Is(err, sql.ErrNoRows) {
		_, _ = tx.ExecContext(ctx, `DELETE FROM book_fts WHERE book_id = ?`, bookID)
		return "", false, tx.Commit()
	}
	if err != nil {
		return "", false, err
	}
	if status != "indexing" && status != "pending" {
		return "", false, nil
	}
	if status == "pending" {
		if _, err := tx.ExecContext(ctx, `UPDATE books SET index_status = 'indexing', index_error = NULL WHERE id = ?`, bookID); err != nil {
			return "", false, err
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM book_fts WHERE book_id = ?`, bookID); err != nil {
		return "", false, err
	}
	if err := tx.Commit(); err != nil {
		return "", false, err
	}
	return sha, true, nil
}

func (s *Store) indexBookFTSBatch(ctx context.Context, bookID, expectedSHA string, hasCursor *bool, lastChapterIdx *int) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	var sha, status string
	err = tx.QueryRowContext(ctx, `SELECT sha256, index_status FROM books WHERE id = ?`, bookID).Scan(&sha, &status)
	if errors.Is(err, sql.ErrNoRows) {
		_, _ = tx.ExecContext(ctx, `DELETE FROM book_fts WHERE book_id = ?`, bookID)
		return true, tx.Commit()
	}
	if err != nil {
		return false, err
	}
	if sha != expectedSHA || status != "indexing" {
		return true, nil
	}

	var rows *sql.Rows
	if !*hasCursor {
		rows, err = tx.QueryContext(ctx, `
			SELECT chapter_index, title, content FROM book_chapters
			WHERE book_id = ? ORDER BY chapter_index ASC LIMIT ?
		`, bookID, ftsBatchMaxChapters)
	} else {
		rows, err = tx.QueryContext(ctx, `
			SELECT chapter_index, title, content FROM book_chapters
			WHERE book_id = ? AND chapter_index > ? ORDER BY chapter_index ASC LIMIT ?
		`, bookID, *lastChapterIdx, ftsBatchMaxChapters)
	}
	if err != nil {
		return false, err
	}

	type chapterRow struct {
		index   int
		title   string
		content string
	}
	fetched := make([]chapterRow, 0, ftsBatchMaxChapters)
	for rows.Next() {
		var r chapterRow
		if err := rows.Scan(&r.index, &r.title, &r.content); err != nil {
			rows.Close()
			return false, err
		}
		fetched = append(fetched, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return false, err
	}
	rows.Close()

	consumed := 0
	if len(fetched) > 0 {
		ftsStmt, err := tx.PrepareContext(ctx, `INSERT INTO book_fts (book_id, chapter_index, title, content) VALUES (?, ?, ?, ?)`)
		if err != nil {
			return false, err
		}
		batchBytes := 0
		for _, ch := range fetched {
			chBytes := len(ch.title) + len(ch.content)
			if consumed > 0 && batchBytes+chBytes > ftsBatchMaxBytes {
				break
			}
			if _, err := ftsStmt.ExecContext(ctx, bookID, ch.index, ch.title, ch.content); err != nil {
				ftsStmt.Close()
				return false, err
			}
			batchBytes += chBytes
			consumed++
			*hasCursor = true
			*lastChapterIdx = ch.index
		}
		ftsStmt.Close()
	}

	done := len(fetched) == 0 || (consumed == len(fetched) && len(fetched) < ftsBatchMaxChapters)
	if done {
		if _, err := tx.ExecContext(ctx, `
			UPDATE books SET index_status = 'ready', index_error = NULL
			WHERE id = ? AND sha256 = ? AND index_status = 'indexing'
		`, bookID, expectedSHA); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return done, nil
}

func (s *Store) CancelUpload(ctx context.Context, id, scope string) error {
	res, err := s.db.ExecContext(ctx, `DELETE FROM uploads WHERE id = ? AND scope = ?`, id, NormalizeScope(scope))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	_ = os.Remove(s.uploadPartPath(id))
	return nil
}

func hashFile(path string) (int64, string, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func writeAtomic(dst string, data []byte, mode os.FileMode) error {
	dir := filepath.Dir(dst)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	ok := false
	defer func() {
		if !ok {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpName, mode); err != nil {
		return err
	}
	if err := os.Rename(tmpName, dst); err != nil {
		return err
	}
	ok = true
	return nil
}
