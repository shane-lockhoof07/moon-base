package status

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"moon-base/internal/config"
	"moon-base/internal/snapshot"
)

var now = time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)

// fakeKube serves canned API responses by path.
type fakeKube map[string]string

func (f fakeKube) Get(_ context.Context, path string, v any) error {
	body, ok := f[path]
	if !ok {
		return errors.New("404")
	}
	return json.Unmarshal([]byte(body), v)
}

const deployments = `{"items":[
 {"metadata":{"name":"api","namespace":"books"},"spec":{"replicas":1,"selector":{"matchLabels":{"app":"api"}}},"status":{"readyReplicas":1}},
 {"metadata":{"name":"frontend","namespace":"books"},"spec":{"replicas":2,"selector":{"matchLabels":{"app":"frontend"}}},"status":{"readyReplicas":1}},
 {"metadata":{"name":"jellyfin","namespace":"media"},"spec":{"replicas":0,"selector":{"matchLabels":{"app":"jellyfin"}}},"status":{}},
 {"metadata":{"name":"worker","namespace":"receipts"},"spec":{"replicas":1,"selector":{"matchLabels":{"app":"worker"}}},"status":{"readyReplicas":0}},
 {"metadata":{"name":"api","namespace":"receipts"},"spec":{"replicas":1,"selector":{"matchLabels":{"app":"api"}}},"status":{"readyReplicas":1}},
 {"metadata":{"name":"coredns","namespace":"kube-system"},"spec":{"replicas":1,"selector":{"matchLabels":{"k8s-app":"kube-dns"}}},"status":{"readyReplicas":1}}
]}`

// receipts/api restarted 2 minutes ago; books/api restarted long ago.
const pods = `{"items":[
 {"metadata":{"name":"a","namespace":"receipts","labels":{"app":"api"}},"status":{"containerStatuses":[{"restartCount":2,"state":{"running":{"startedAt":"2026-12-01T11:58:00Z"}}}]}},
 {"metadata":{"name":"b","namespace":"books","labels":{"app":"api"}},"status":{"containerStatuses":[{"restartCount":5,"state":{"running":{"startedAt":"2026-11-20T00:00:00Z"}}}]}}
]}`

const pvcs = `{"items":[
 {"metadata":{"name":"db","namespace":"books"},"spec":{"volumeName":"pv-1","resources":{"requests":{"storage":"1Gi"}}},"status":{"phase":"Bound","capacity":{"storage":"1Gi"}}},
 {"metadata":{"name":"stuck","namespace":"books","deletionTimestamp":"2026-12-01T00:00:00Z"},"spec":{},"status":{"phase":"Bound"}},
 {"metadata":{"name":"waiting","namespace":"receipts"},"spec":{"resources":{"requests":{"storage":"500M"}}},"status":{"phase":"Pending"}},
 {"metadata":{"name":"sys","namespace":"kube-system"},"spec":{},"status":{"phase":"Bound"}}
]}`

func cfg() config.Config {
	c := config.Default()
	c.HostName = "testpi"
	c.Drives = []config.Drive{
		{ID: "media1", Label: "Media 1", Mount: "/mnt/media1", Device: "sda"},
		{ID: "media2", Label: "Media 2", Mount: "/mnt/media2", Device: "sdb"},
	}
	return c
}

func i64(v int64) *int64        { return &v }
func f64(v float64) *float64    { return &v }
func tp(t time.Time) *time.Time { return &t }

func healthySmart(temp int64) *snapshot.Smart {
	return &snapshot.Smart{Passed: true, TempC: i64(temp), Reallocated: i64(0), Pending: i64(0), Uncorrectable: i64(0), Hours: i64(100)}
}

func snap() *snapshot.Snapshot {
	return &snapshot.Snapshot{
		Version: 1, CollectedAt: now, TempC: f64(51.24),
		MemTotalKB: 8000000, MemAvailKB: 4000000, UptimeSec: 74*86400 + 5*3600 + 47*60,
		Mounts: []snapshot.Mount{
			{Path: "/", TotalBytes: 500e9, FreeBytes: 400e9},
			{Path: "/mnt/media1", TotalBytes: 3000e9, FreeBytes: 1500e9},
			{Path: "/mnt/media2", TotalBytes: 3000e9, FreeBytes: 2500e9},
		},
		Mdstat: "Personalities : [raid1]\nmd0 : active raid1 sdb2[1] sda2[0]\n      104792064 blocks super 1.2 [2/2] [UU]\n\nunused devices: <none>\n",
		Docker: []snapshot.Container{
			{Name: "photos_server", State: "running", Status: "Up 3 days (healthy)"},
			{Name: "photos_ml", State: "running", Status: "Up 3 days (unhealthy)"},
			{Name: "photos_db", State: "exited", Status: "Exited (0) 2 hours ago"},
		},
		Smart:   map[string]*snapshot.Smart{"sda": healthySmart(41), "sdb": healthySmart(42)},
		SmartAt: tp(now.Add(-5 * time.Minute)),
	}
}

func builder(k fakeKube, s *snapshot.Snapshot) *Builder {
	st := &snapshot.Store{}
	if s != nil {
		st.Put(s, now)
	}
	b := &Builder{Cfg: cfg(), Snap: st}
	if k != nil {
		b.Kube = k
	}
	return b
}

func full() fakeKube {
	return fakeKube{"/apis/apps/v1/deployments": deployments, "/api/v1/pods": pods, "/api/v1/persistentvolumeclaims": pvcs}
}

func TestApps(t *testing.T) {
	doc := builder(full(), snap()).Build(context.Background(), now)
	got := map[string]App{}
	var order []string
	for _, a := range doc.Apps {
		got[a.ID] = a
		order = append(order, a.ID)
	}
	want := map[string][2]string{
		"books/api":            {"RUNNING", "1/1 ready"},
		"books/frontend":       {"DEGRADED", "1/2 replicas ready"},
		"media/jellyfin":       {"OFFLINE", "scaled to 0 replicas"},
		"receipts/worker":      {"DOWN", "0/1 replicas ready"},
		"receipts/api":         {"DEGRADED", "restarted 2x recently"},
		"docker/photos_server": {"RUNNING", "1/1 ready"},
		"docker/photos_ml":     {"DOWN", "health check failing"},
		"docker/photos_db":     {"DOWN", "0/1 replicas ready"},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d apps %v, want %d (kube-system excluded)", len(got), order, len(want))
	}
	for id, w := range want {
		a, ok := got[id]
		if !ok {
			t.Errorf("%s missing", id)
			continue
		}
		if a.State != w[0] || a.Detail != w[1] {
			t.Errorf("%s = %s %q, want %s %q", id, a.State, a.Detail, w[0], w[1])
		}
	}
	if got["books/api"].Restarts != 5 {
		t.Errorf("books/api restarts = %d, want 5", got["books/api"].Restarts)
	}
	// Sorted by namespace then name; one colour per namespace.
	if strings.Join(order, ",") != "books/api,books/frontend,docker/photos_db,docker/photos_ml,docker/photos_server,media/jellyfin,receipts/api,receipts/worker" {
		t.Errorf("order = %v", order)
	}
	if got["books/api"].Color != got["books/frontend"].Color || got["books/api"].Color == got["media/jellyfin"].Color {
		t.Error("colours should be per namespace")
	}
}

func TestNoKubeStillShowsDocker(t *testing.T) {
	doc := builder(nil, snap()).Build(context.Background(), now)
	if len(doc.Apps) != 3 || doc.Apps[0].Source != "docker" {
		t.Fatalf("apps = %+v", doc.Apps)
	}
	if len(doc.Volumes) != 0 || doc.Volumes == nil {
		t.Errorf("volumes = %#v, want empty, non-nil", doc.Volumes)
	}
}

func TestKubeErrorsDegradeQuietly(t *testing.T) {
	doc := builder(fakeKube{}, snap()).Build(context.Background(), now)
	if len(doc.Apps) != 3 {
		t.Errorf("apps = %d, want the 3 docker ones", len(doc.Apps))
	}
}

func TestHost(t *testing.T) {
	h := builder(nil, snap()).Build(context.Background(), now).Host
	if h.Name != "testpi" || *h.TempC != 51.2 || *h.MemPct != 50 || *h.DiskPct != 20 || *h.Uptime != "74d 5h 47m" {
		t.Errorf("host = %+v %v %v %v %v", h, *h.TempC, *h.MemPct, *h.DiskPct, *h.Uptime)
	}
	if h.Level != "OK" || len(h.Problems) != 0 {
		t.Errorf("level %s %v", h.Level, h.Problems)
	}

	s := snap()
	s.TempC = f64(81)
	s.MemAvailKB = 1000000 // 87.5% used
	h = builder(nil, s).Build(context.Background(), now).Host
	if h.Level != "CRIT" || len(h.Problems) != 2 {
		t.Errorf("hot + memory: %s %v", h.Level, h.Problems)
	}
}

func TestHostWithoutSnapshot(t *testing.T) {
	doc := builder(nil, nil).Build(context.Background(), now)
	if doc.Host.Level != "WARN" || doc.Host.TempC != nil || doc.Host.Problems[0] != "Host collector not reporting" {
		t.Errorf("host = %+v", doc.Host)
	}
	for _, d := range doc.Drives {
		if d.State != "DOWN" || d.Detail != "no data from the host" {
			t.Errorf("drive %+v", d)
		}
	}
}

func TestStaleSnapshotIsIgnored(t *testing.T) {
	b := builder(nil, snap())
	doc := b.Build(context.Background(), now.Add(3*time.Minute)) // max age 120 s
	if doc.Host.Level != "WARN" || len(doc.Apps) != 0 {
		t.Errorf("stale snapshot used: %+v", doc.Host)
	}
}

func TestDrives(t *testing.T) {
	cases := []struct {
		name   string
		mod    func(s *snapshot.Snapshot)
		state  string
		detail string
	}{
		{"ok", func(s *snapshot.Snapshot) {}, "OK", "1.50 TB free · 41°C"},
		{"not mounted", func(s *snapshot.Snapshot) { s.Mounts = s.Mounts[:1] }, "DOWN", "not mounted"},
		{"smart failed", func(s *snapshot.Snapshot) { s.Smart["sda"].Passed = false }, "CRIT", "SMART health check FAILED"},
		{"pending sectors", func(s *snapshot.Snapshot) { s.Smart["sda"].Pending = i64(3) }, "CRIT", "3 bad sector(s) — replace this drive"},
		{"overheating", func(s *snapshot.Snapshot) { s.Smart["sda"].TempC = i64(61) }, "CRIT", "overheating: 61°C"},
		{"raid degraded", func(s *snapshot.Snapshot) {
			s.Mdstat = "md0 : active raid1 sdb2[1] sda2[0](F)\n      104792064 blocks [2/1] [_U]\n"
		}, "DEGRADED", "RAID mirror degraded"},
		{"raid resync", func(s *snapshot.Snapshot) {
			s.Mdstat = "md0 : active raid1 sdb2[1] sda2[0]\n      [2/2] [UU]\n      [==>....]  resync = 12.6%\n"
		}, "DEGRADED", "RAID mirror degraded"},
		{"warm", func(s *snapshot.Snapshot) { s.Smart["sda"].TempC = i64(52) }, "DEGRADED", "running warm: 52°C"},
		{"nearly full", func(s *snapshot.Snapshot) { s.Mounts[1].FreeBytes = 100e9 }, "DEGRADED", "nearly full: 97% used"},
		{"filling", func(s *snapshot.Snapshot) { s.Mounts[1].FreeBytes = 450e9 }, "DEGRADED", "filling up: 85% used"},
		{"stale smart ignored", func(s *snapshot.Snapshot) {
			s.Smart["sda"].Passed = false
			s.SmartAt = tp(now.Add(-2 * time.Hour))
		}, "OK", "1.50 TB free"},
		{"unreadable disk", func(s *snapshot.Snapshot) { s.Smart["sda"] = nil }, "OK", "1.50 TB free"},
		{"small free", func(s *snapshot.Snapshot) {
			s.Mounts[1] = snapshot.Mount{Path: "/mnt/media1", TotalBytes: 1000e9, FreeBytes: 389e9}
		}, "OK", "389 GB free · 41°C"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s := snap()
			c.mod(s)
			d := builder(nil, s).Build(context.Background(), now).Drives[0]
			if d.State != c.state || d.Detail != c.detail {
				t.Errorf("= %s %q, want %s %q", d.State, d.Detail, c.state, c.detail)
			}
		})
	}
}

func TestRaidMembership(t *testing.T) {
	md := "md0 : active raid1 sdab2[1] sdb2[0]\n      [2/1] [_U]\n"
	if raidDegraded(md, "sda") {
		t.Error("sda matched sdab2")
	}
	if !raidDegraded(md, "sdb") {
		t.Error("sdb2 not matched")
	}
}

func TestVolumes(t *testing.T) {
	vs := builder(full(), nil).Build(context.Background(), now).Volumes
	if len(vs) != 3 {
		t.Fatalf("volumes = %+v", vs)
	}
	if vs[0].ID != "books/db" || vs[0].State != "OK" || vs[0].Detail != "1 Gi bound" || *vs[0].Volume != "pv-1" || *vs[0].CapacityGi != 1 {
		t.Errorf("db = %+v", vs[0])
	}
	if vs[1].Phase != "Terminating" || vs[1].State != "DOWN" {
		t.Errorf("stuck = %+v", vs[1])
	}
	if vs[2].State != "DOWN" || vs[2].CapacityGi != nil || *vs[2].RequestedGi != 0.5 {
		t.Errorf("waiting = %+v", vs[2])
	}
}

func TestParseQuantity(t *testing.T) {
	for in, want := range map[string]float64{"10Gi": 10 << 30, "500M": 5e8, "1.5Ti": 1.5 * (1 << 40), "1024": 1024, "2k": 2000} {
		if got, ok := ParseQuantity(in); !ok || got != want {
			t.Errorf("%s = %v %v, want %v", in, got, ok, want)
		}
	}
	for _, in := range []string{"", "Gi", "abc", "-1Gi"} {
		if _, ok := ParseQuantity(in); ok {
			t.Errorf("%q accepted", in)
		}
	}
}

func TestDocShape(t *testing.T) {
	// The frontend reads these keys; keep them stable.
	b, _ := json.Marshal(builder(full(), snap()).Build(context.Background(), now))
	var m map[string]any
	json.Unmarshal(b, &m)
	for _, k := range []string{"generatedAt", "host", "apps", "drives", "volumes", "agents"} {
		if _, ok := m[k]; !ok {
			t.Errorf("missing %s", k)
		}
	}
	app := m["apps"].([]any)[0].(map[string]any)
	for _, k := range []string{"id", "name", "namespace", "blurb", "state", "color", "detail", "source", "restarts"} {
		if _, ok := app[k]; !ok {
			t.Errorf("app missing %s", k)
		}
	}
	drive := m["drives"].([]any)[0].(map[string]any)
	if _, ok := drive["smart"].(map[string]any)["pending"]; !ok {
		t.Error("drive.smart.pending missing")
	}
}
