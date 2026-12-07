package server

import (
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"sync"
)

var gzipWriterPool = sync.Pool{
	New: func() any {
		// Level 5 gives near-default ratio at roughly half the CPU cost.
		w, _ := gzip.NewWriterLevel(io.Discard, 5)
		return w
	},
}

func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet ||
			r.Header.Get("Range") != "" ||
			r.Header.Get("Upgrade") != "" ||
			!acceptsGzip(r.Header.Get("Accept-Encoding")) {
			next.ServeHTTP(w, r)
			return
		}

		gw := &gzipResponseWriter{ResponseWriter: w}
		defer gw.Close()
		next.ServeHTTP(gw, r)
	})
}

func acceptsGzip(header string) bool {
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		semi := strings.IndexByte(part, ';')
		coding := part
		params := ""
		if semi >= 0 {
			coding = strings.TrimSpace(part[:semi])
			params = strings.ToLower(strings.TrimSpace(part[semi+1:]))
		}
		if strings.EqualFold(coding, "gzip") {
			if strings.Contains(params, "q=0") && !strings.Contains(params, "q=0.") {
				return false
			}
			// Reject q=0.0 / q=0.00 / q=0.000
			if strings.Contains(params, "q=0.") {
				qIdx := strings.Index(params, "q=")
				qVal := params[qIdx+2:]
				if semi2 := strings.IndexByte(qVal, ';'); semi2 >= 0 {
					qVal = qVal[:semi2]
				}
				qVal = strings.TrimSpace(qVal)
				if qVal == "0.0" || qVal == "0.00" || qVal == "0.000" {
					return false
				}
			}
			return true
		}
	}
	return false
}

func isCompressibleContentType(ct string) bool {
	if ct == "" {
		return false
	}
	if semi := strings.IndexByte(ct, ';'); semi >= 0 {
		ct = ct[:semi]
	}
	ct = strings.ToLower(strings.TrimSpace(ct))
	if strings.HasPrefix(ct, "text/") {
		return true
	}
	switch ct {
	case "application/json",
		"application/javascript",
		"application/x-javascript",
		"application/xhtml+xml",
		"application/xml",
		"application/oebps-package+xml",
		"application/x-dtbncx+xml",
		"application/smil+xml",
		"application/manifest+json",
		"application/wasm",
		"image/svg+xml",
		"font/ttf",
		"font/otf",
		"application/font-sfnt",
		"application/vnd.ms-opentype":
		return true
	default:
		return false
	}
}

func appendVary(h http.Header, token string) {
	for _, existing := range h.Values("Vary") {
		for _, part := range strings.Split(existing, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return
			}
		}
	}
	h.Add("Vary", token)
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	compressing bool
}

func (w *gzipResponseWriter) decide(status int, sniff []byte) {
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true

	hdr := w.Header()
	if status < 200 ||
		status == http.StatusNoContent ||
		status == http.StatusNotModified ||
		status == http.StatusPartialContent ||
		hdr.Get("Content-Encoding") != "" {
		w.ResponseWriter.WriteHeader(status)
		return
	}

	ct := hdr.Get("Content-Type")
	if ct == "" && len(sniff) > 0 {
		ct = http.DetectContentType(sniff)
		hdr.Set("Content-Type", ct)
	}
	if !isCompressibleContentType(ct) {
		w.ResponseWriter.WriteHeader(status)
		return
	}

	appendVary(hdr, "Accept-Encoding")
	hdr.Del("Content-Length")
	hdr.Set("Content-Encoding", "gzip")
	if etag := hdr.Get("ETag"); etag != "" && !strings.HasPrefix(etag, "W/") {
		hdr.Set("ETag", "W/"+etag)
	}

	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(w.ResponseWriter)
	w.gz = gz
	w.compressing = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *gzipResponseWriter) WriteHeader(status int) {
	w.decide(status, nil)
}

func (w *gzipResponseWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.decide(http.StatusOK, p)
	}
	if w.compressing && w.gz != nil {
		return w.gz.Write(p)
	}
	return w.ResponseWriter.Write(p)
}

func (w *gzipResponseWriter) Flush() {
	if w.compressing && w.gz != nil {
		_ = w.gz.Flush()
	}
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *gzipResponseWriter) Close() {
	if w.gz != nil {
		_ = w.gz.Close()
		w.gz.Reset(io.Discard)
		gzipWriterPool.Put(w.gz)
		w.gz = nil
	}
}

func (w *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}
