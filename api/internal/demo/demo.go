// Package demo serves a made-up homelab, for a public demo with no cluster
// and no host behind it. It moves a little over time, so the board looks
// alive: host numbers drift and one service takes a turn being unwell every
// few minutes.
package demo

import (
	"context"
	"fmt"
	"math"
	"time"

	"moon-base/internal/ai"
	"moon-base/internal/snapshot"
	"moon-base/internal/status"
)

type Source struct {
	HostName string
}

type fakeApp struct{ ns, name string }

var fleet = []fakeApp{
	{"books", "api"}, {"books", "frontend"},
	{"receipts", "api"}, {"receipts", "worker"}, {"receipts", "frontend"},
	{"media", "jellyfin"}, {"recipes", "mealie"},
	{"budget", "api"}, {"budget", "ui"},
	{"moon-base", "api"}, {"moon-base", "frontend"},
	{"docker", "photos_server"}, {"docker", "photos_ml"}, {"docker", "photos_db"}, {"docker", "photos_cache"},
}

var palette = []int{
	0x4FA3D1, 0x9B6DD6, 0x5BC98A, 0xE0A13A, 0xD1685F, 0xC45FA0,
	0x5FB0C4, 0x8A7FD6, 0x6FC46F, 0xD48A4A, 0xCF6B8A, 0x7C9FD6,
}

func (s Source) Build(_ context.Context, now time.Time) status.Doc {
	name := s.HostName
	if name == "" {
		name = "demo-pi"
	}
	minute := now.Unix() / 60
	// Every 4 minutes a different app is unwell for one of them.
	sick := -1
	if minute%4 == 0 {
		sick = int(minute/4) % len(fleet)
	}

	nsColor := map[string]int{}
	var apps []status.App
	for i, a := range fleet {
		if _, ok := nsColor[a.ns]; !ok {
			nsColor[a.ns] = palette[len(nsColor)%len(palette)]
		}
		src, id := "k3s", a.ns+"/"+a.name
		if a.ns == "docker" {
			src, id = "docker", "docker/"+a.name
		}
		st, detail := "RUNNING", "1/1 ready"
		switch {
		case a.name == "jellyfin":
			st, detail = "OFFLINE", "scaled to 0 replicas"
		case i == sick:
			st, detail = "DEGRADED", "restarted 1x recently"
		}
		apps = append(apps, status.App{
			ID: id, Name: a.name, Namespace: a.ns, Blurb: a.ns, State: st,
			Color: nsColor[a.ns], Detail: detail, Source: src,
		})
	}

	// Gentle drift, the same for everyone looking at the same moment.
	t := float64(now.Unix())
	temp := round1(52 + 4*math.Sin(t/600))
	mem := round1(44 + 6*math.Sin(t/900+1))
	disk := 31.4
	up := fmt.Sprintf("%dd %dh %dm", 40+minute/1440%30, minute/60%24, minute%60)

	return status.Doc{
		GeneratedAt: now.UTC().Format(time.RFC3339),
		Host: status.Host{
			Name: name, TempC: &temp, MemPct: &mem, DiskPct: &disk, Uptime: &up,
			Level: "OK", Problems: []string{},
		},
		Apps: apps,
		Drives: []status.Drive{
			drive("media1", "Media 1", "/mnt/media1", "sda", 3000, 1210, 41),
			drive("media2", "Media 2", "/mnt/media2", "sdb", 3000, 2385, 43),
		},
		Volumes: []status.Volume{
			volume("books", "books-db", 1), volume("receipts", "receipts-db", 1),
			volume("recipes", "mealie-data", 5),
		},
		Agents: agents(minute),
		Demo:   true,
	}
}

func drive(id, label, mount, dev string, totalGB, freeGB float64, temp int64) status.Drive {
	used := round1((totalGB - freeGB) * 100 / totalGB)
	zero := int64(0)
	hours := int64(21000)
	return status.Drive{
		ID: id, Name: label, Mount: mount, Device: dev, State: "OK",
		UsedPct: &used, FreeGB: &freeGB, TotalGB: &totalGB,
		Detail: fmt.Sprintf("%.2f TB free · %d°C", freeGB/1000, temp),
		Smart: &snapshot.Smart{
			Passed: true, TempC: &temp, Reallocated: &zero, Pending: &zero,
			Uncorrectable: &zero, Hours: &hours,
		},
	}
}

func volume(ns, name string, gi float64) status.Volume {
	return status.Volume{
		ID: ns + "/" + name, Name: name, Namespace: ns, State: "OK", Phase: "Bound",
		CapacityGi: &gi, RequestedGi: &gi, Detail: fmt.Sprintf("%.0f Gi bound", gi),
	}
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

// agents: a local model that works, idles and sleeps in turn (a 6-minute
// cycle), and a cloud model that drops by now and then.
func agents(minute int64) []ai.Agent {
	local := ai.Agent{ID: "pc-ollama", Name: "PC (Ollama)", Kind: "local", Models: []string{}}
	switch minute % 6 {
	case 0, 1:
		local.State, local.Visiting, local.Models = "WORKING", "receipts", []string{"qwen3.5:9b"}
		local.Detail = "working for receipts (sort)"
	case 2:
		local.State, local.Models, local.Detail = "IDLE", []string{"qwen3.5:9b"}, "idle, qwen3.5:9b in memory"
	case 3, 4:
		local.State, local.Detail = "ASLEEP", "the machine is asleep"
	default:
		local.State, local.Detail = "WAKING", "waking the machine up"
	}
	cloud := ai.Agent{ID: "claude", Name: "Claude", Kind: "cloud", State: "IDLE",
		Models: []string{"claude-opus-5-5"}, Detail: "waiting for work", Failed: 0}
	if minute%10 == 7 {
		cloud.State, cloud.Visiting, cloud.Detail = "WORKING", "books", "working for books (summarize)"
	}
	if minute%8 == 5 {
		local.Failed = 1
		local.Detail += " · 1 failed"
	}
	return []ai.Agent{cloud, local}
}
