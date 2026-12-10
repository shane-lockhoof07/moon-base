// Package ai reads an AI job hub's summary (model-hub's GET /api/summary)
// and turns each model endpoint into an "agent" the board draws as a
// visiting alien.
//
// It is optional: with no URL there are no agents. The summary is fetched
// at most every 15 seconds; when the hub stops answering, the last agents are
// kept for two minutes, then shown as DOWN.
package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"sync"
	"time"
)

// Agent is one model endpoint. State is WORKING, IDLE, WAKING, ASLEEP, DOWN
// or OFFLINE (a cloud model with no key).
type Agent struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Kind     string   `json:"kind"` // local | cloud
	State    string   `json:"state"`
	Models   []string `json:"models"`
	Visiting string   `json:"visiting"` // the app (namespace) it is working for, or ""
	Failed   int      `json:"failed"`   // unresolved failed jobs on this provider
	Detail   string   `json:"detail"`
}

// The parts of the summary this package reads.
type summary struct {
	Running []struct {
		App      string `json:"app"`
		Kind     string `json:"kind"`
		Provider string `json:"provider"`
		Model    string `json:"model"`
		State    string `json:"state"`
	} `json:"running"`
	Failed []struct {
		Provider string `json:"provider"`
	} `json:"failed"`
	Endpoints []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Provider string `json:"provider"`
		State    string `json:"state"`
		Loaded   []struct {
			Model string `json:"model"`
		} `json:"loaded"`
		Model string `json:"model"`
	} `json:"endpoints"`
}

const (
	refresh = 15 * time.Second
	stale   = 2 * time.Minute
)

type Client struct {
	URL   string // e.g. http://api.model-hub.svc:8080/api/summary
	Token string
	HTTP  *http.Client

	mu      sync.Mutex
	agents  []Agent
	okAt    time.Time
	triedAt time.Time
}

func New(url, token string) *Client {
	return &Client{URL: url, Token: token, HTTP: &http.Client{Timeout: 4 * time.Second}}
}

// Agents returns the current agents, fetching when the last fetch is older
// than 15 s. Never nil.
func (c *Client) Agents(ctx context.Context, now time.Time) []Agent {
	if c == nil {
		return []Agent{}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.triedAt.IsZero() || now.Sub(c.triedAt) >= refresh {
		c.triedAt = now
		if s, err := c.fetch(ctx); err == nil {
			c.agents, c.okAt = FromSummary(s), now
		}
	}
	if c.okAt.IsZero() {
		return []Agent{}
	}
	out := append([]Agent(nil), c.agents...)
	if now.Sub(c.okAt) > stale {
		for i := range out {
			out[i].State, out[i].Visiting = "DOWN", ""
			out[i].Detail = "the AI job hub is not answering"
		}
	}
	return out
}

func (c *Client) fetch(ctx context.Context) (summary, error) {
	var s summary
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.URL, nil)
	if err != nil {
		return s, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return s, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return s, fmt.Errorf("ai summary: %s", resp.Status)
	}
	if err := json.NewDecoder(http.MaxBytesReader(nil, resp.Body, 1<<20)).Decode(&s); err != nil {
		return s, err
	}
	if s.Endpoints == nil {
		return s, errors.New("ai summary: no endpoints")
	}
	return s, nil
}

// FromSummary maps a hub summary to agents, one per endpoint.
func FromSummary(s summary) []Agent {
	out := make([]Agent, 0, len(s.Endpoints))
	for _, e := range s.Endpoints {
		a := Agent{ID: e.ID, Name: e.Name, Kind: "local", Models: []string{}}
		if e.Provider == "claude" {
			a.Kind = "cloud"
		}
		for _, l := range e.Loaded {
			a.Models = append(a.Models, l.Model)
		}
		if a.Kind == "cloud" && e.Model != "" {
			a.Models = append(a.Models, e.Model)
		}
		for _, f := range s.Failed {
			if f.Provider == e.Provider {
				a.Failed++
			}
		}
		var busy []string
		for _, r := range s.Running {
			if r.Provider == e.Provider && r.State == "running" {
				if a.Visiting == "" {
					a.Visiting = r.App
				}
				busy = append(busy, r.Kind)
			}
		}
		switch e.State {
		case "up", "ready":
			if len(busy) > 0 {
				a.State = "WORKING"
				a.Detail = fmt.Sprintf("working for %s (%s)", a.Visiting, busy[0])
				if len(busy) > 1 {
					a.Detail = fmt.Sprintf("working for %s and %d more", a.Visiting, len(busy)-1)
				}
			} else {
				a.State, a.Detail = "IDLE", "waiting for work"
				if len(a.Models) > 0 && a.Kind == "local" {
					a.Detail = "idle, " + a.Models[0] + " in memory"
				}
			}
		case "waking":
			a.State, a.Detail = "WAKING", "waking the machine up"
		case "asleep":
			a.State, a.Detail = "ASLEEP", "the machine is asleep"
		case "not_configured":
			a.State, a.Detail = "OFFLINE", "not set up"
		default:
			a.State, a.Detail = "DOWN", "not answering"
		}
		if a.Failed > 0 {
			a.Detail += fmt.Sprintf(" · %d failed", a.Failed)
		}
		out = append(out, a)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Kind < out[j].Kind })
	return out
}
