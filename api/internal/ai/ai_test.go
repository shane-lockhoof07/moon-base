package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

const sample = `{
 "running":[{"app":"capture","kind":"sort","provider":"ollama","model":"qwen3.5:9b","state":"running"}],
 "failed":[{"provider":"ollama"},{"provider":"claude"},{"provider":"ollama"}],
 "endpoints":[
  {"id":"pc-ollama","name":"PC (Ollama)","provider":"ollama","state":"up","loaded":[{"model":"qwen3.5:9b"}]},
  {"id":"claude","name":"Claude","provider":"claude","state":"not_configured","model":"claude-opus-5-5"}
 ]}`

func TestFromSummary(t *testing.T) {
	var s summary
	if err := json.Unmarshal([]byte(sample), &s); err != nil {
		t.Fatal(err)
	}
	a := FromSummary(s)
	if len(a) != 2 {
		t.Fatalf("%d agents", len(a))
	}
	pc, cl := a[1], a[0] // cloud sorts first
	if pc.ID != "pc-ollama" || pc.State != "WORKING" || pc.Visiting != "capture" || pc.Failed != 2 || pc.Models[0] != "qwen3.5:9b" {
		t.Fatalf("pc: %+v", pc)
	}
	if cl.State != "OFFLINE" || cl.Kind != "cloud" || cl.Failed != 1 || cl.Visiting != "" {
		t.Fatalf("claude: %+v", cl)
	}
	for st, want := range map[string]string{"asleep": "ASLEEP", "waking": "WAKING", "down": "DOWN", "weird": "DOWN"} {
		s.Endpoints[0].State = st
		if got := FromSummary(s)[1].State; got != want {
			t.Errorf("%s -> %s, want %s", st, got, want)
		}
	}
}

func TestClientCachesAndGoesStale(t *testing.T) {
	var calls atomic.Int32
	var fail atomic.Bool
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer tok" || fail.Load() {
			w.WriteHeader(401)
			return
		}
		io.WriteString(w, sample)
	}))
	defer hub.Close()
	c := New(hub.URL, "tok")
	t0 := time.Now()
	if a := c.Agents(context.Background(), t0); len(a) != 2 {
		t.Fatalf("first: %v", a)
	}
	c.Agents(context.Background(), t0.Add(5*time.Second))
	if calls.Load() != 1 {
		t.Fatalf("not cached: %d calls", calls.Load())
	}
	fail.Store(true)
	if a := c.Agents(context.Background(), t0.Add(30*time.Second)); a[1].State != "WORKING" {
		t.Fatalf("kept while briefly failing: %+v", a[1])
	}
	if a := c.Agents(context.Background(), t0.Add(3*time.Minute)); a[1].State != "DOWN" || a[1].Visiting != "" {
		t.Fatalf("stale: %+v", a[1])
	}
	var nilc *Client
	if a := nilc.Agents(context.Background(), t0); a == nil || len(a) != 0 {
		t.Fatal("nil client")
	}
}
