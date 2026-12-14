// Package server is the HTTP side: the status document for the board, and
// the ingest endpoint the host collector pushes to.
package server

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"moon-base/internal/release"
	"moon-base/internal/snapshot"
	"moon-base/internal/status"
)

// Source produces the status document. The live Builder and demo mode both
// satisfy it.
type Source interface {
	Build(ctx context.Context, now time.Time) status.Doc
}

type Server struct {
	Source Source
	Snap   *snapshot.Store
	// IngestToken guards POST /api/ingest. Empty disables ingest.
	IngestToken string
	CacheFor    time.Duration
	Log         *slog.Logger
	Now         func() time.Time
	// Release gives the version and whether there is a newer one.
	Release func() release.Notice

	mu       sync.Mutex
	cached   []byte
	cachedAt time.Time
}

func (s *Server) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Write([]byte("ok\n"))
	})
	mux.HandleFunc("GET /api/status", s.status)
	mux.HandleFunc("POST /api/ingest", s.ingest)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	return headers(mux)
}

func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	now := s.now()
	s.mu.Lock()
	if s.cached == nil || now.Sub(s.cachedAt) > s.CacheFor {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		doc := s.Source.Build(ctx, now)
		cancel()
		if s.Release != nil {
			n := s.Release()
			doc.Release = &n
		}
		b, err := json.Marshal(doc)
		if err != nil {
			s.mu.Unlock()
			s.Log.Error("encoding status failed", "err", err)
			writeError(w, http.StatusInternalServerError, "status unavailable")
			return
		}
		s.cached, s.cachedAt = b, now
	}
	body := s.cached
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	w.Write(body)
}

func (s *Server) ingest(w http.ResponseWriter, r *http.Request) {
	if s.IngestToken == "" || s.Snap == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || subtle.ConstantTimeCompare([]byte(got), []byte(s.IngestToken)) != 1 {
		s.Log.Warn("ingest rejected: bad token", "remote", r.RemoteAddr)
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeError(w, http.StatusUnsupportedMediaType, "send application/json")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, snapshot.MaxBytes)
	snap, err := snapshot.Decode(r.Body)
	if err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "too large")
			return
		}
		s.Log.Warn("ingest rejected: invalid snapshot", "err", err)
		writeError(w, http.StatusBadRequest, "invalid snapshot")
		return
	}
	s.Snap.Put(snap, s.now())
	// The next status request should reflect it straight away.
	s.mu.Lock()
	s.cached = nil
	s.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
