package server

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Crashmere/Folio/internal/store"
)

type Config struct {
	Prefix  string
	Origins []string
	Version string
	Assets  fs.FS
}

type Server struct {
	store      *store.Store
	cfg        Config
	origins    map[string]bool
	assetETags map[string]string
	epubCache  *epubArchiveCache
}

var (
	fingerprintedAsset  = regexp.MustCompile(`^assets/.+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$`)
	versionedPdfjsAsset = regexp.MustCompile(`^pdfjs/[0-9]+\.[0-9]+\.[0-9]+/.+$`)
)

func NormalizePrefix(prefix string) (string, error) {
	if prefix == "" {
		prefix = "/folio/"
	}
	if !strings.HasPrefix(prefix, "/") || strings.ContainsAny(prefix, "?#\\") || (path.Clean(prefix) != strings.TrimSuffix(prefix, "/") && prefix != "/") {
		return "", fmt.Errorf("prefix must be a clean absolute URL path")
	}
	return strings.TrimSuffix(prefix, "/") + "/", nil
}

func NewHandler(st *store.Store, cfg Config) (http.Handler, error) {
	prefix, err := NormalizePrefix(cfg.Prefix)
	if err != nil {
		return nil, err
	}
	cfg.Prefix = prefix
	s := &Server{
		store:      st,
		cfg:        cfg,
		origins:    map[string]bool{},
		assetETags: map[string]string{},
		epubCache:  newEPUBArchiveCache(epubCacheMaxOpen),
	}
	if err := s.prepareAssets(); err != nil {
		return nil, err
	}
	for _, origin := range cfg.Origins {
		u, err := url.Parse(strings.TrimSpace(origin))
		if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
			return nil, fmt.Errorf("FOLIO_ORIGINS requires exact HTTPS origins")
		}
		s.origins["https://"+strings.ToLower(u.Host)] = true
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET "+prefix+"healthz", s.health)

	base := prefix + "api"
	mux.HandleFunc("GET "+base+"/library", s.library)
	mux.HandleFunc("GET "+base+"/books", s.listBooks)
	mux.HandleFunc("GET "+base+"/books/{id}", s.getBook)
	mux.HandleFunc("PATCH "+base+"/books/{id}", s.patchBook)
	mux.HandleFunc("POST "+base+"/books/{id}/cover", s.replaceCover)
	mux.HandleFunc("POST "+base+"/books/{id}/reindex-toc", s.reindexBookTOC)
	mux.HandleFunc("DELETE "+base+"/books/{id}", s.trashBook)
	mux.HandleFunc("POST "+base+"/books/{id}/restore", s.restoreBook)
	mux.HandleFunc("POST "+base+"/books/purge", s.purgeBooks)

	mux.HandleFunc("GET "+base+"/books/{id}/file", s.bookFile)
	mux.HandleFunc("GET "+base+"/books/{id}/download", s.bookDownload)
	mux.HandleFunc("GET "+base+"/books/{id}/cover", s.bookCover)
	mux.HandleFunc("GET "+base+"/books/{id}/epub/init", s.bookEpubInit)
	mux.HandleFunc("GET "+base+"/books/{id}/epub/entry/{path...}", s.bookEpubEntry)
	mux.HandleFunc("GET "+base+"/books/{id}/chapters", s.listChapters)
	mux.HandleFunc("GET "+base+"/books/{id}/chapters/{index}", s.getChapter)

	mux.HandleFunc("PUT "+base+"/books/{id}/progress", s.saveProgress)
	mux.HandleFunc("POST "+base+"/books/{id}/bookmarks", s.addBookmark)
	mux.HandleFunc("DELETE "+base+"/books/{id}/bookmarks/{bid}", s.deleteBookmark)
	mux.HandleFunc("POST "+base+"/books/{id}/highlights", s.saveHighlight)
	mux.HandleFunc("PATCH "+base+"/books/{id}/highlights/{hid}", s.updateHighlight)
	mux.HandleFunc("DELETE "+base+"/books/{id}/highlights/{hid}", s.deleteHighlight)
	mux.HandleFunc("POST "+base+"/books/{id}/notes", s.createBookNote)
	mux.HandleFunc("PATCH "+base+"/books/{id}/notes/{nid}", s.updateBookNote)
	mux.HandleFunc("DELETE "+base+"/books/{id}/notes/{nid}", s.deleteBookNote)
	mux.HandleFunc("GET "+base+"/books/{id}/search", s.searchBook)

	mux.HandleFunc("POST "+base+"/stats/sessions", s.recordSession)
	mux.HandleFunc("GET "+base+"/stats", s.stats)
	mux.HandleFunc("PUT "+base+"/settings/goal", s.saveGoal)

	mux.HandleFunc("GET "+base+"/uploads", s.listUploads)
	mux.HandleFunc("POST "+base+"/uploads", s.startUpload)
	mux.HandleFunc("PATCH "+base+"/uploads/{id}", s.appendUpload)
	mux.HandleFunc("POST "+base+"/uploads/{id}/complete", s.completeUpload)
	mux.HandleFunc("DELETE "+base+"/uploads/{id}", s.cancelUpload)

	mux.HandleFunc(base+"/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "接口不存在")
	})

	if prefix != "/" {
		mux.HandleFunc(strings.TrimSuffix(prefix, "/"), func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, prefix, http.StatusPermanentRedirect)
		})
	}
	mux.HandleFunc(prefix, s.static)

	return withGzip(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")
		if strings.HasPrefix(r.URL.Path, base+"/") {
			if !isLoopback(r.RemoteAddr) {
				writeError(w, http.StatusForbidden, "请通过已授权的服务入口访问")
				return
			}
			if r.Method != "GET" && r.Method != "HEAD" {
				if !s.trustedWrite(r) {
					writeError(w, http.StatusForbidden, "请求来源未授权")
					return
				}
			}
		}
		mux.ServeHTTP(w, r)
	})), nil
}

func (s *Server) prepareAssets() error {
	if s.cfg.Assets == nil {
		return nil
	}
	return fs.WalkDir(s.cfg.Assets, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := fs.ReadFile(s.cfg.Assets, p)
		if err != nil {
			return err
		}
		sum := sha256.Sum256(data)
		s.assetETags[p] = `"` + hex.EncodeToString(sum[:12]) + `"`
		return nil
	})
}

func isLoopback(address string) bool {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (s *Server) trustedWrite(r *http.Request) bool {
	if !isLoopback(r.RemoteAddr) {
		return false
	}
	proxied := r.Header.Get("X-Forwarded-Proto") != "" ||
		r.Header.Get("X-Forwarded-Host") != "" ||
		r.Header.Get("X-Forwarded-For") != "" ||
		r.Header.Get("Forwarded") != ""
	host := strings.ToLower(r.Host)
	if strings.ContainsAny(host, "/\\, \t\r\n") || host == "" {
		return false
	}
	origin := r.Header.Get("Origin")
	if proxied {
		if r.Header.Get("X-Forwarded-Proto") != "https" {
			return false
		}
		if forwarded := r.Header.Get("X-Forwarded-Host"); forwarded != "" && strings.ToLower(forwarded) != host {
			return false
		}
		if origin != "https://"+host {
			return false
		}
		return len(s.origins) == 0 || s.origins[origin]
	}
	parsed, err := url.Parse("http://" + host)
	if err != nil {
		return false
	}
	ip := net.ParseIP(parsed.Hostname())
	if parsed.Hostname() != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return false
	}
	if origin == "" {
		return true
	}
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	return origin == scheme+"://"+host
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		log.Printf("writeJSON error: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"error": message})
}

func apiError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "资源不存在")
	case errors.Is(err, store.ErrInvalid):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, store.ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	default:
		log.Printf("internal error: %v", err)
		writeError(w, http.StatusInternalServerError, "服务器内部错误")
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any, allowEmpty bool) error {
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) && allowEmpty {
			return nil
		}
		return fmt.Errorf("%w: invalid JSON body", store.ErrInvalid)
	}
	return nil
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if err := s.store.Ping(r.Context()); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "error"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "version": s.cfg.Version})
}

func requestScope(r *http.Request) string {
	return store.NormalizeScope(r.URL.Query().Get("scope"))
}

func (s *Server) library(w http.ResponseWriter, r *http.Request) {
	lib, err := s.store.Library(r.Context(), requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	body, err := json.Marshal(lib)
	if err != nil {
		apiError(w, err)
		return
	}
	sum := sha256.Sum256(body)
	etag := `W/"` + hex.EncodeToString(sum[:8]) + `"`
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	if _, err := w.Write(body); err != nil {
		log.Printf("library write error: %v", err)
	}
}

func (s *Server) listBooks(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	books, total, err := s.store.ListBooks(r.Context(), store.BookFilter{
		Scope:   requestScope(r),
		Query:   q.Get("q"),
		Status:  q.Get("status"),
		Format:  q.Get("format"),
		Tag:     q.Get("tag"),
		Series:  q.Get("series"),
		Trashed: q.Get("trashed") == "true" || q.Get("trashed") == "1",
		Sort:    q.Get("sort"),
		Limit:   limit,
		Offset:  offset,
	})
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"books": books, "total": total})
}

func (s *Server) getBook(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	bk, err := s.store.GetBookScoped(r.Context(), id, requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	bookmarks, err := s.store.ListBookmarks(r.Context(), id)
	if err != nil {
		apiError(w, err)
		return
	}
	highlights, err := s.store.ListHighlights(r.Context(), id)
	if err != nil {
		apiError(w, err)
		return
	}
	bookNotes, err := s.store.ListBookNotes(r.Context(), id)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"book":       bk,
		"bookmarks":  bookmarks,
		"highlights": highlights,
		"bookNotes":  bookNotes,
	})
}

func (s *Server) patchBook(w http.ResponseWriter, r *http.Request) {
	var raw map[string]json.RawMessage
	if err := decodeJSON(w, r, &raw, false); err != nil {
		apiError(w, err)
		return
	}
	var patch store.BookPatch
	if v, ok := raw["title"]; ok {
		patch.HasTitle = true
		if err := json.Unmarshal(v, &patch.Title); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}
	if v, ok := raw["author"]; ok {
		patch.HasAuthor = true
		if err := json.Unmarshal(v, &patch.Author); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}
	if v, ok := raw["series"]; ok {
		patch.HasSeries = true
		if string(v) != "null" {
			var sv string
			if err := json.Unmarshal(v, &sv); err != nil {
				apiError(w, store.ErrInvalid)
				return
			}
			patch.Series = &sv
		}
	}
	if v, ok := raw["seriesIndex"]; ok {
		patch.HasSeriesIndex = true
		if string(v) != "null" {
			var fv float64
			if err := json.Unmarshal(v, &fv); err != nil {
				apiError(w, store.ErrInvalid)
				return
			}
			patch.SeriesIndex = &fv
		}
	}
	if v, ok := raw["publisher"]; ok {
		patch.HasPublisher = true
		if string(v) != "null" {
			var pv string
			if err := json.Unmarshal(v, &pv); err != nil {
				apiError(w, store.ErrInvalid)
				return
			}
			patch.Publisher = &pv
		}
	}
	if v, ok := raw["publishedDate"]; ok {
		patch.HasPublishedDate = true
		if string(v) != "null" {
			var dv string
			if err := json.Unmarshal(v, &dv); err != nil {
				apiError(w, store.ErrInvalid)
				return
			}
			patch.PublishedDate = &dv
		}
	}
	if v, ok := raw["description"]; ok {
		patch.HasDescription = true
		if err := json.Unmarshal(v, &patch.Description); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}
	if v, ok := raw["tags"]; ok {
		patch.HasTags = true
		if err := json.Unmarshal(v, &patch.Tags); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}
	if v, ok := raw["shelfStatus"]; ok {
		patch.HasShelfStatus = true
		if err := json.Unmarshal(v, &patch.ShelfStatus); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}
	if v, ok := raw["hidden"]; ok {
		patch.HasHidden = true
		if err := json.Unmarshal(v, &patch.Hidden); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}

	bk, err := s.store.PatchBook(r.Context(), r.PathValue("id"), requestScope(r), patch)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": bk})
}

func (s *Server) replaceCover(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
	var imgBytes []byte
	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "multipart/form-data") {
		if err := r.ParseMultipartForm(16 << 20); err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
		file, _, err := r.FormFile("cover")
		if err != nil {
			file, _, err = r.FormFile("file")
		}
		if err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
		defer file.Close()
		imgBytes, err = io.ReadAll(io.LimitReader(file, 16<<20))
		if err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	} else {
		var err error
		imgBytes, err = io.ReadAll(r.Body)
		if err != nil {
			apiError(w, store.ErrInvalid)
			return
		}
	}
	bk, err := s.store.ReplaceCover(r.Context(), r.PathValue("id"), requestScope(r), imgBytes)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": bk})
}

func (s *Server) trashBook(w http.ResponseWriter, r *http.Request) {
	bk, err := s.store.TrashBook(r.Context(), r.PathValue("id"), requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": bk})
}

func (s *Server) restoreBook(w http.ResponseWriter, r *http.Request) {
	bk, err := s.store.RestoreBook(r.Context(), r.PathValue("id"), requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": bk})
}

func (s *Server) purgeBooks(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID  string   `json:"id"`
		IDs []string `json:"ids"`
	}
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	ids := in.IDs
	if in.ID != "" {
		ids = append(ids, in.ID)
	}
	n, err := s.store.PurgeBooks(r.Context(), ids, requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"purged": n})
}

func contentTypeForFormat(format string) string {
	switch format {
	case "epub":
		return "application/epub+zip"
	case "pdf":
		return "application/pdf"
	case "mobi":
		return "application/x-mobipocket-ebook"
	case "azw3":
		return "application/vnd.amazon.ebook"
	case "txt":
		return "text/plain; charset=utf-8"
	case "md":
		return "text/markdown; charset=utf-8"
	default:
		return "application/octet-stream"
	}
}

func (s *Server) bookFile(w http.ResponseWriter, r *http.Request) {
	sha, format, origName, _, err := s.store.GetBookFileMeta(r.Context(), r.PathValue("id"))
	if err != nil {
		apiError(w, err)
		return
	}
	fullPath := s.store.OriginalPath(sha, format)
	f, err := os.Open(fullPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "原件文件缺失")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		apiError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentTypeForFormat(format))
	w.Header().Set("ETag", `"`+sha+`"`)
	v := r.URL.Query().Get("v")
	if v != "" && (v == sha || (len(sha) >= 12 && v == sha[:12])) {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	http.ServeContent(w, r, origName, info.ModTime(), f)
}

func (s *Server) bookDownload(w http.ResponseWriter, r *http.Request) {
	sha, format, origName, _, err := s.store.GetBookFileMeta(r.Context(), r.PathValue("id"))
	if err != nil {
		apiError(w, err)
		return
	}
	fullPath := s.store.OriginalPath(sha, format)
	f, err := os.Open(fullPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "原件文件缺失")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		apiError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentTypeForFormat(format))
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": origName}))
	w.Header().Set("ETag", `"`+sha+`"`)
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, origName, info.ModTime(), f)
}

func (s *Server) bookCover(w http.ResponseWriter, r *http.Request) {
	_, _, _, coverRel, err := s.store.GetBookFileMeta(r.Context(), r.PathValue("id"))
	if err != nil {
		apiError(w, err)
		return
	}
	coverPath := s.store.CoverFilePath(coverRel)
	if coverPath == "" {
		writeError(w, http.StatusNotFound, "无封面图像")
		return
	}
	f, err := os.Open(coverPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "无封面图像")
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		apiError(w, err)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("ETag", `"`+coverRel+`"`)
	if r.URL.Query().Get("v") != "" {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	http.ServeContent(w, r, coverRel, info.ModTime(), f)
}

func (s *Server) listChapters(w http.ResponseWriter, r *http.Request) {
	chapters, err := s.store.ListChapters(r.Context(), r.PathValue("id"))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"chapters": chapters})
}

func (s *Server) getChapter(w http.ResponseWriter, r *http.Request) {
	idx, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || idx < 0 {
		apiError(w, store.ErrInvalid)
		return
	}
	ch, err := s.store.GetChapter(r.Context(), r.PathValue("id"), idx)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"chapter": ch})
}

func (s *Server) saveProgress(w http.ResponseWriter, r *http.Request) {
	var in store.ProgressInput
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	bk, err := s.store.SaveProgress(r.Context(), r.PathValue("id"), in)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": bk})
}

func (s *Server) addBookmark(w http.ResponseWriter, r *http.Request) {
	var in store.BookmarkInput
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	bm, err := s.store.AddBookmark(r.Context(), r.PathValue("id"), in)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"bookmark": bm})
}

func (s *Server) deleteBookmark(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteBookmark(r.Context(), r.PathValue("id"), r.PathValue("bid")); err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) saveHighlight(w http.ResponseWriter, r *http.Request) {
	var in store.HighlightInput
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	hl, err := s.store.SaveHighlight(r.Context(), r.PathValue("id"), in)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"highlight": hl})
}

func (s *Server) updateHighlight(w http.ResponseWriter, r *http.Request) {
	var in store.HighlightPatch
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	hl, err := s.store.UpdateHighlight(r.Context(), r.PathValue("id"), r.PathValue("hid"), in)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"highlight": hl})
}

func (s *Server) deleteHighlight(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteHighlight(r.Context(), r.PathValue("id"), r.PathValue("hid")); err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) createBookNote(w http.ResponseWriter, r *http.Request) {
	var in store.BookNoteInput
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	note, err := s.store.CreateBookNote(r.Context(), r.PathValue("id"), in)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"note": note})
}

func (s *Server) updateBookNote(w http.ResponseWriter, r *http.Request) {
	var in store.BookNotePatch
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	note, err := s.store.UpdateBookNote(r.Context(), r.PathValue("id"), r.PathValue("nid"), in)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"note": note})
}

func (s *Server) deleteBookNote(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteBookNote(r.Context(), r.PathValue("id"), r.PathValue("nid")); err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) reindexBookTOC(w http.ResponseWriter, r *http.Request) {
	bk, err := s.store.ReindexBookTOC(r.Context(), r.PathValue("id"), requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"book": bk})
}

func (s *Server) searchBook(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var fromChap, toChap *int
	if raw := strings.TrimSpace(q.Get("fromChapter")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 0 {
			apiError(w, fmt.Errorf("%w: invalid fromChapter", store.ErrInvalid))
			return
		}
		fromChap = &v
	}
	if raw := strings.TrimSpace(q.Get("toChapter")); raw != "" {
		v, err := strconv.Atoi(raw)
		if err != nil || v < 0 {
			apiError(w, fmt.Errorf("%w: invalid toChapter", store.ErrInvalid))
			return
		}
		toChap = &v
	}
	matches, err := s.store.SearchBookScoped(r.Context(), r.PathValue("id"), q.Get("q"), fromChap, toChap)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"matches": matches})
}

func (s *Server) recordSession(w http.ResponseWriter, r *http.Request) {
	var in store.SessionInput
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	if err := s.store.RecordSession(r.Context(), in); err != nil {
		apiError(w, err)
		return
	}
	daily, _ := s.store.DailyStats(r.Context(), 7, requestScope(r))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "dailyStats": daily})
}

func (s *Server) stats(w http.ResponseWriter, r *http.Request) {
	rng := r.URL.Query().Get("range")
	if rng == "" {
		rng = "7d"
	}
	out, err := s.store.StatsSummary(r.Context(), rng, requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) saveGoal(w http.ResponseWriter, r *http.Request) {
	var in struct {
		AnnualGoal int `json:"annualGoal"`
	}
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	if err := s.store.SetAnnualGoal(r.Context(), in.AnnualGoal); err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"annualGoal": in.AnnualGoal})
}

func (s *Server) listUploads(w http.ResponseWriter, r *http.Request) {
	uploads, err := s.store.ListUploads(r.Context(), requestScope(r))
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"uploads": uploads})
}

func (s *Server) startUpload(w http.ResponseWriter, r *http.Request) {
	var in struct {
		SHA256    string `json:"sha256"`
		Filename  string `json:"filename"`
		TotalSize int64  `json:"totalSize"`
		Scope     string `json:"scope"`
	}
	if err := decodeJSON(w, r, &in, false); err != nil {
		apiError(w, err)
		return
	}
	scope := in.Scope
	if scope == "" {
		scope = requestScope(r)
	}
	u, existingBook, dup, err := s.store.StartUpload(r.Context(), in.SHA256, in.Filename, in.TotalSize, scope)
	if err != nil {
		apiError(w, err)
		return
	}
	if dup {
		writeJSON(w, http.StatusOK, map[string]any{
			"duplicate":      true,
			"book":           existingBook,
			"existingHidden": existingBook.Hidden,
			"trashed":        existingBook.TrashedAt != "",
		})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"duplicate": false, "upload": u})
}

func (s *Server) appendUpload(w http.ResponseWriter, r *http.Request) {
	rawOff := r.Header.Get("Upload-Offset")
	if rawOff == "" {
		rawOff = r.URL.Query().Get("offset")
	}
	offset, err := strconv.ParseInt(rawOff, 10, 64)
	if err != nil || offset < 0 {
		apiError(w, fmt.Errorf("%w: valid Upload-Offset required", store.ErrInvalid))
		return
	}
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(600 * time.Second))
	u, err := s.store.AppendUpload(r.Context(), r.PathValue("id"), offset, r.Body)
	if err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"upload": u})
}

func (s *Server) completeUpload(w http.ResponseWriter, r *http.Request) {
	var opts store.CompleteUploadOptions
	if err := decodeJSON(w, r, &opts, true); err != nil {
		apiError(w, err)
		return
	}
	bk, dup, err := s.store.CompleteUploadWithOptions(r.Context(), r.PathValue("id"), opts)
	if err != nil {
		apiError(w, err)
		return
	}
	replaced := strings.TrimSpace(opts.ReplaceBookID) != "" && !dup
	out := map[string]any{"book": bk, "duplicate": dup, "replaced": replaced}
	if dup && bk != nil {
		out["existingHidden"] = bk.Hidden
		out["trashed"] = bk.TrashedAt != ""
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) cancelUpload(w http.ResponseWriter, r *http.Request) {
	if err := s.store.CancelUpload(r.Context(), r.PathValue("id"), requestScope(r)); err != nil {
		apiError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) static(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" && r.Method != "HEAD" {
		writeError(w, http.StatusMethodNotAllowed, "请求方法不支持")
		return
	}
	if s.cfg.Assets == nil {
		http.NotFound(w, r)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, s.cfg.Prefix)
	name = strings.TrimPrefix(path.Clean("/"+name), "/")
	if name == "" {
		name = "index.html"
	}
	if info, err := fs.Stat(s.cfg.Assets, name); err != nil || info.IsDir() {
		if path.Ext(name) != "" || strings.HasPrefix(name, "assets/") || strings.HasPrefix(name, "pdfjs/") {
			http.NotFound(w, r)
			return
		}
		name = "index.html"
	}
	file, err := s.cfg.Assets.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	reader, ok := file.(io.ReadSeeker)
	if !ok {
		http.NotFound(w, r)
		return
	}
	info, err := file.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if etag := s.assetETags[name]; etag != "" {
		w.Header().Set("ETag", etag)
	}
	switch strings.ToLower(path.Ext(name)) {
	case ".ico":
		w.Header().Set("Content-Type", "image/x-icon")
	case ".svg":
		w.Header().Set("Content-Type", "image/svg+xml")
	case ".png":
		w.Header().Set("Content-Type", "image/png")
	case ".webmanifest":
		w.Header().Set("Content-Type", "application/manifest+json")
	case ".mjs", ".js":
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	case ".wasm":
		w.Header().Set("Content-Type", "application/wasm")
	case ".css":
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
	case ".bcmap", ".pfb", ".icc":
		w.Header().Set("Content-Type", "application/octet-stream")
	case ".ttf":
		w.Header().Set("Content-Type", "font/ttf")
	case ".otf":
		w.Header().Set("Content-Type", "font/otf")
	}
	w.Header().Set("Cache-Control", "private, no-cache")
	if fingerprintedAsset.MatchString(name) || versionedPdfjsAsset.MatchString(name) {
		w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
	} else if name == "favicon.svg" || name == "favicon.ico" || name == "apple-touch-icon.png" {
		w.Header().Set("Cache-Control", "public, no-cache")
	}
	http.ServeContent(w, r, name, info.ModTime(), reader)
}
