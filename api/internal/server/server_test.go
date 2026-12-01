package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"moon-base/internal/config"
	"moon-base/internal/demo"
	"moon-base/internal/snapshot"
	"moon-base/internal/status"
)

const token = "0123456789abcdef0123456789abcdef" // a test value, not a secret. gitleaks:allow

var now = time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

func newServer() *Server {
	c := config.Default()
	c.Drives = []config.Drive{{ID: "media1", Label: "Media 1", Mount: "/mnt/media1", Device: "sda"}}
	b := &status.Builder{Cfg: c, Snap: &snapshot.Store{}}
	return &Server{
		Source: b, Snap: b.Snap, IngestToken: token, CacheFor: 5 * time.Second,
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		Now: func() time.Time { return now },
	}
}

const goodSnap = `{"version":1,"collectedAt":"2026-12-01T12:00:00Z","tempC":50.5,
 "memTotalKB":100,"memAvailableKB":50,"uptimeSec":3600,
 "mounts":[{"path":"/","totalBytes":100,"freeBytes":80},{"path":"/mnt/media1","totalBytes":1000000000000,"freeBytes":500000000000}],
 "mdstat":"","docker":[{"name":"photos","state":"running","status":"Up 1 hour"}],
 "smart":{"sda":{"passed":true,"tempC":40,"reallocated":0,"pending":0,"uncorrectable":0,"hours":5}},
 "smartAt":"2026-12-01T11:55:00Z"}`

func do(h http.Handler, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

var auth = map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json"}

func TestIngestThenStatus(t *testing.T) {
	s := newServer()
	h := s.Handler()

	// Before any ingest the host is flagged, and the cache is primed.
	w := do(h, "GET", "/api/status", "", nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "Host collector not reporting") {
		t.Fatalf("before: %d %s", w.Code, w.Body)
	}

	if w := do(h, "POST", "/api/ingest", goodSnap, auth); w.Code != 204 {
		t.Fatalf("ingest: %d %s", w.Code, w.Body)
	}
	// The ingest invalidates the cache, so this is fresh.
	w = do(h, "GET", "/api/status", "", nil)
	var doc status.Doc
	if err := json.Unmarshal(w.Body.Bytes(), &doc); err != nil {
		t.Fatal(err)
	}
	if doc.Host.Level != "OK" || len(doc.Apps) != 1 || doc.Drives[0].State != "OK" {
		t.Errorf("after: %+v", doc)
	}
}

func TestIngestRejections(t *testing.T) {
	h := newServer().Handler()
	cases := []struct {
		name string
		body string
		hdr  map[string]string
		code int
	}{
		{"no token", goodSnap, map[string]string{"Content-Type": "application/json"}, 401},
		{"wrong token", goodSnap, map[string]string{"Authorization": "Bearer " + strings.Repeat("x", 32), "Content-Type": "application/json"}, 401},
		{"not bearer", goodSnap, map[string]string{"Authorization": token, "Content-Type": "application/json"}, 401},
		{"wrong type", goodSnap, map[string]string{"Authorization": "Bearer " + token, "Content-Type": "text/plain"}, 415},
		{"unknown field", strings.Replace(goodSnap, `"version":1`, `"version":1,"extra":1`, 1), auth, 400},
		{"bad version", strings.Replace(goodSnap, `"version":1`, `"version":2`, 1), auth, 400},
		{"free over total", strings.Replace(goodSnap, `"freeBytes":80`, `"freeBytes":800`, 1), auth, 400},
		{"too large", `{"mdstat":"` + strings.Repeat("a", snapshot.MaxBytes) + `"}`, auth, 413},
		{"trailing", goodSnap + "{}", auth, 400},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if w := do(h, "POST", "/api/ingest", c.body, c.hdr); w.Code != c.code {
				t.Errorf("= %d %s, want %d", w.Code, w.Body, c.code)
			}
		})
	}
}

func TestIngestOffWithoutToken(t *testing.T) {
	s := newServer()
	s.IngestToken = ""
	if w := do(s.Handler(), "POST", "/api/ingest", goodSnap, map[string]string{"Authorization": "Bearer ", "Content-Type": "application/json"}); w.Code != 404 {
		t.Errorf("= %d", w.Code)
	}
}

func TestHeadersAndRoutes(t *testing.T) {
	h := newServer().Handler()
	w := do(h, "GET", "/api/status", "", nil)
	if w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Error("CORS header present")
	}
	if w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("Cache-Control") != "no-store" {
		t.Errorf("headers %v", w.Header())
	}
	if w := do(h, "GET", "/healthz", "", nil); w.Code != 200 {
		t.Errorf("healthz %d", w.Code)
	}
	if w := do(h, "GET", "/api/ingest", "", nil); w.Code != 404 {
		t.Errorf("GET ingest %d", w.Code)
	}
	if w := do(h, "GET", "/etc/passwd", "", nil); w.Code != 404 || strings.Contains(w.Body.String(), "passwd") {
		t.Errorf("unknown path %d %s", w.Code, w.Body)
	}
}

type counting struct{ n int }

func (c *counting) Build(context.Context, time.Time) status.Doc { c.n++; return status.Doc{} }

func TestCache(t *testing.T) {
	src := &counting{}
	s := newServer()
	s.Source = src
	clock := now
	s.Now = func() time.Time { return clock }
	h := s.Handler()
	do(h, "GET", "/api/status", "", nil)
	do(h, "GET", "/api/status", "", nil)
	if src.n != 1 {
		t.Errorf("built %d times within the cache window", src.n)
	}
	clock = clock.Add(6 * time.Second)
	do(h, "GET", "/api/status", "", nil)
	if src.n != 2 {
		t.Errorf("built %d times after expiry", src.n)
	}
}

func TestDemo(t *testing.T) {
	s := newServer()
	s.Source, s.Snap, s.IngestToken = demo.Source{HostName: "demo-pi"}, nil, ""
	h := s.Handler()
	var doc status.Doc
	json.Unmarshal(do(h, "GET", "/api/status", "", nil).Body.Bytes(), &doc)
	if doc.Host.Name != "demo-pi" || !doc.Demo || len(doc.Apps) < 10 || len(doc.Drives) != 2 || len(doc.Volumes) == 0 {
		t.Errorf("demo doc = %+v", doc)
	}
	if w := do(h, "POST", "/api/ingest", goodSnap, auth); w.Code != 404 {
		t.Errorf("demo ingest = %d", w.Code)
	}
}
