// Package status assembles the document the board draws: apps from the
// Kubernetes API and Docker, host health, drives and volumes.
//
// The JSON shape is the frontend's contract (mock/services.js, mock/main.js).
package status

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"moon-base/internal/ai"
	"moon-base/internal/config"
	"moon-base/internal/kube"
	"moon-base/internal/release"
	"moon-base/internal/snapshot"
)

type App struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Blurb     string `json:"blurb"`
	State     string `json:"state"`
	Color     int    `json:"color"`
	Detail    string `json:"detail"`
	Source    string `json:"source"`
	Restarts  int    `json:"restarts"`
}

type Host struct {
	Name     string   `json:"name"`
	TempC    *float64 `json:"tempC"`
	MemPct   *float64 `json:"memPct"`
	DiskPct  *float64 `json:"diskPct"`
	Uptime   *string  `json:"uptime"`
	Level    string   `json:"level"`
	Problems []string `json:"problems"`
}

type Drive struct {
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	Mount   string          `json:"mount"`
	Device  string          `json:"device"`
	State   string          `json:"state"`
	UsedPct *float64        `json:"usedPct"`
	FreeGB  *float64        `json:"freeGB"`
	TotalGB *float64        `json:"totalGB"`
	Detail  string          `json:"detail"`
	Smart   *snapshot.Smart `json:"smart,omitempty"`
}

type Volume struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Namespace   string   `json:"namespace"`
	State       string   `json:"state"`
	Phase       string   `json:"phase"`
	CapacityGi  *float64 `json:"capacityGi"`
	RequestedGi *float64 `json:"requestedGi"`
	Volume      *string  `json:"volume"`
	Detail      string   `json:"detail"`
}

type Doc struct {
	GeneratedAt string   `json:"generatedAt"`
	Host        Host     `json:"host"`
	Apps        []App    `json:"apps"`
	Drives      []Drive  `json:"drives"`
	Volumes     []Volume `json:"volumes"`
	// AI model endpoints, drawn as visiting aliens (internal/ai).
	Agents []ai.Agent `json:"agents"`
	// Demo marks made-up data, so the board can say so.
	Demo bool `json:"demo,omitempty"`
	// Release is the board's own version, and a newer one if there is.
	Release *release.Notice `json:"release,omitempty"`
}

// Colours are per namespace, so every tile in a group matches.
var palette = []int{
	0x4FA3D1, 0x9B6DD6, 0x5BC98A, 0xE0A13A, 0xD1685F, 0xC45FA0,
	0x5FB0C4, 0x8A7FD6, 0x6FC46F, 0xD48A4A, 0xCF6B8A, 0x7C9FD6,
}

type Builder struct {
	Cfg  config.Config
	Kube kube.Getter // nil outside a cluster: no k3s apps or volumes
	Snap *snapshot.Store
	AI   *ai.Client // nil: no agents
	Log  func(msg string, args ...any)
}

// app is an app before it gets a state.
type app struct {
	id, name, ns, source     string
	desired, ready           int
	restarts, restartsRecent int
	unhealthy                bool
}

func (b *Builder) logf(msg string, args ...any) {
	if b.Log != nil {
		b.Log(msg, args...)
	}
}

func (b *Builder) Build(ctx context.Context, now time.Time) Doc {
	snap := b.Snap.Latest(now, b.Cfg.SnapshotMaxAge())

	apps := b.k8sApps(ctx, now)
	if snap != nil {
		apps = append(apps, dockerApps(snap)...)
	}
	sort.Slice(apps, func(i, j int) bool {
		if apps[i].ns != apps[j].ns {
			return apps[i].ns < apps[j].ns
		}
		return apps[i].name < apps[j].name
	})

	nsSet := map[string]bool{}
	for _, a := range apps {
		nsSet[a.ns] = true
	}
	nss := make([]string, 0, len(nsSet))
	for ns := range nsSet {
		nss = append(nss, ns)
	}
	sort.Strings(nss)
	color := map[string]int{}
	for i, ns := range nss {
		color[ns] = palette[i%len(palette)]
	}

	out := make([]App, 0, len(apps))
	for _, a := range apps {
		st := appState(a)
		out = append(out, App{
			ID: a.id, Name: a.name, Namespace: a.ns, Blurb: a.ns, State: st,
			Color: color[a.ns], Detail: describe(a, st), Source: a.source, Restarts: a.restarts,
		})
	}

	return Doc{
		GeneratedAt: now.UTC().Format(time.RFC3339),
		Host:        b.host(snap),
		Apps:        out,
		Drives:      b.drives(snap, now),
		Volumes:     b.volumes(ctx),
		Agents:      b.AI.Agents(ctx, now),
	}
}

// --- Apps ------------------------------------------------------------------

func (b *Builder) k8sApps(ctx context.Context, now time.Time) []app {
	if b.Kube == nil {
		return nil
	}
	var deps kube.DeploymentList
	if err := b.Kube.Get(ctx, "/apis/apps/v1/deployments", &deps); err != nil {
		b.logf("listing deployments failed", "err", err)
		return nil
	}
	var pods kube.PodList
	if err := b.Kube.Get(ctx, "/api/v1/pods", &pods); err != nil {
		b.logf("listing pods failed", "err", err)
	}

	var apps []app
	for _, d := range deps.Items {
		ns := d.Metadata.Namespace
		if b.Cfg.Excluded(ns) {
			continue
		}
		desired := 1 // the API's default when spec.replicas is unset
		if d.Spec.Replicas != nil {
			desired = *d.Spec.Replicas
		}
		total, recent := restarts(&pods, ns, d.Spec.Selector.MatchLabels, now, b.Cfg.RestartWindow())
		apps = append(apps, app{
			id: ns + "/" + d.Metadata.Name, name: d.Metadata.Name, ns: ns, source: "k3s",
			desired: desired, ready: d.Status.ReadyReplicas,
			restarts: total, restartsRecent: recent,
		})
	}
	return apps
}

// restarts counts a deployment's container restarts, and how many of them
// happened within the window: a container that started recently with a
// non-zero restart count has just restarted.
func restarts(pods *kube.PodList, ns string, sel map[string]string, now time.Time, window time.Duration) (total, recent int) {
	if len(sel) == 0 {
		return 0, 0
	}
	for _, p := range pods.Items {
		if p.Metadata.Namespace != ns || !matches(p.Metadata.Labels, sel) {
			continue
		}
		for _, cs := range p.Status.ContainerStatuses {
			total += cs.RestartCount
			if cs.RestartCount > 0 && cs.State.Running != nil && now.Sub(cs.State.Running.StartedAt) < window {
				recent += cs.RestartCount
			}
		}
	}
	return total, recent
}

func matches(labels, sel map[string]string) bool {
	for k, v := range sel {
		if labels[k] != v {
			return false
		}
	}
	return true
}

func dockerApps(s *snapshot.Snapshot) []app {
	apps := make([]app, 0, len(s.Docker))
	for _, c := range s.Docker {
		status := strings.ToLower(c.Status)
		unhealthy := strings.Contains(status, "unhealthy")
		starting := strings.Contains(status, "health: starting")
		ready := 0
		if c.State == "running" && !unhealthy {
			ready = 1
		}
		apps = append(apps, app{
			id: "docker/" + c.Name, name: c.Name, ns: "docker", source: "docker",
			desired: 1, ready: ready, unhealthy: unhealthy || starting,
		})
	}
	return apps
}

func appState(a app) string {
	switch {
	case a.desired == 0:
		return "OFFLINE" // deliberately scaled down
	case a.ready == 0:
		return "DOWN"
	case a.ready < a.desired:
		return "DEGRADED"
	case a.unhealthy:
		return "DEGRADED" // up but its health check is failing
	case a.restartsRecent > 0:
		return "DEGRADED" // crashlooping right now
	}
	return "RUNNING"
}

func describe(a app, state string) string {
	switch state {
	case "OFFLINE":
		return "scaled to 0 replicas"
	case "DOWN":
		if a.unhealthy {
			return "health check failing" // a running container Docker marks unhealthy
		}
		return fmt.Sprintf("0/%d replicas ready", a.desired)
	case "DEGRADED":
		if a.ready < a.desired {
			return fmt.Sprintf("%d/%d replicas ready", a.ready, a.desired)
		}
		if a.unhealthy {
			return "health check failing"
		}
		return fmt.Sprintf("restarted %dx recently", a.restartsRecent)
	}
	return fmt.Sprintf("%d/%d ready", a.ready, a.desired)
}

// --- Host ------------------------------------------------------------------

func (b *Builder) host(s *snapshot.Snapshot) Host {
	h := Host{Name: b.Cfg.HostName, Level: "OK", Problems: []string{}}
	if s == nil {
		h.Level = "WARN"
		h.Problems = append(h.Problems, "Host collector not reporting")
		return h
	}
	if s.TempC != nil {
		h.TempC = ptr(round1(*s.TempC))
	}
	if s.MemTotalKB > 0 {
		h.MemPct = ptr(round1(float64(s.MemTotalKB-s.MemAvailKB) * 100 / float64(s.MemTotalKB)))
	}
	if m, ok := s.Mount("/"); ok && m.TotalBytes > 0 {
		h.DiskPct = ptr(usedPct(m))
	}
	if s.UptimeSec > 0 {
		h.Uptime = ptr(uptime(s.UptimeSec))
	}

	bump := func(lv string) {
		if lv == "CRIT" || (lv == "WARN" && h.Level == "OK") {
			h.Level = lv
		}
	}
	t := b.Cfg.Thresholds
	if v := h.TempC; v != nil {
		if *v >= t.TempC.Crit {
			bump("CRIT")
			h.Problems = append(h.Problems, fmt.Sprintf("CPU %.0f°C — throttling (limit %.0f°C)", *v, t.TempC.Crit))
		} else if *v >= t.TempC.Warn {
			bump("WARN")
			h.Problems = append(h.Problems, fmt.Sprintf("CPU running hot: %.0f°C", *v))
		}
	}
	if v := h.MemPct; v != nil {
		if *v >= t.MemPct.Crit {
			bump("CRIT")
			h.Problems = append(h.Problems, fmt.Sprintf("Memory critical: %.0f%% used", *v))
		} else if *v >= t.MemPct.Warn {
			bump("WARN")
			h.Problems = append(h.Problems, fmt.Sprintf("Memory high: %.0f%% used", *v))
		}
	}
	if v := h.DiskPct; v != nil {
		if *v >= t.DiskPct.Crit {
			bump("CRIT")
			h.Problems = append(h.Problems, fmt.Sprintf("Boot drive nearly full: %.0f%%", *v))
		} else if *v >= t.DiskPct.Warn {
			bump("WARN")
			h.Problems = append(h.Problems, fmt.Sprintf("Boot drive filling: %.0f%% used", *v))
		}
	}
	return h
}

func uptime(secs float64) string {
	s := int(secs)
	d, h, m := s/86400, s%86400/3600, s%3600/60
	switch {
	case d > 0:
		return fmt.Sprintf("%dd %dh %dm", d, h, m)
	case h > 0:
		return fmt.Sprintf("%dh %dm", h, m)
	}
	return fmt.Sprintf("%dm", m)
}

// --- Drives ----------------------------------------------------------------

var mdStateRe = regexp.MustCompile(`\[([U_]+)\]`)

// raidDegraded reports whether dev backs an md array that is not fully
// healthy: a member missing ([U_]) or a rebuild in progress.
func raidDegraded(mdstat, dev string) bool {
	for _, block := range strings.Split(mdstat, "\n\n") {
		if !memberOf(block, dev) {
			continue
		}
		if m := mdStateRe.FindStringSubmatch(block); m != nil && strings.Contains(m[1], "_") {
			return true
		}
		if strings.Contains(block, "recovery") || strings.Contains(block, "resync") {
			return true
		}
	}
	return false
}

// memberOf matches "sda" against members like "sda2[0]", but not "sdab1".
func memberOf(block, dev string) bool {
	for _, f := range strings.Fields(block) {
		if strings.HasPrefix(f, dev) {
			rest := strings.TrimPrefix(f, dev)
			rest = strings.TrimLeft(rest, "0123456789")
			if rest == "" || rest[0] == '[' {
				return true
			}
		}
	}
	return false
}

func (b *Builder) drives(s *snapshot.Snapshot, now time.Time) []Drive {
	t := b.Cfg.Thresholds
	smartFresh := s != nil && s.SmartAt != nil && now.Sub(*s.SmartAt) <= b.Cfg.SmartMaxAge()
	out := make([]Drive, 0, len(b.Cfg.Drives))
	for _, spec := range b.Cfg.Drives {
		d := Drive{ID: spec.ID, Name: spec.Label, Mount: spec.Mount, Device: spec.Device, State: "DOWN", Detail: "not mounted"}
		if s == nil {
			d.State, d.Detail = "DOWN", "no data from the host"
			out = append(out, d)
			continue
		}
		m, ok := s.Mount(spec.Mount)
		if !ok {
			out = append(out, d)
			continue
		}
		if m.TotalBytes == 0 {
			d.Detail = "empty filesystem"
			out = append(out, d)
			continue
		}
		used := usedPct(m)
		d.UsedPct = ptr(used)
		d.FreeGB = ptr(round1(float64(m.FreeBytes) / 1e9))
		d.TotalGB = ptr(round1(float64(m.TotalBytes) / 1e9))

		var sm *snapshot.Smart
		if smartFresh {
			sm = s.Smart[spec.Device]
			d.Smart = sm
		}
		var bad int64
		var temp int64
		if sm != nil {
			for _, p := range []*int64{sm.Reallocated, sm.Pending, sm.Uncorrectable} {
				if p != nil {
					bad += *p
				}
			}
			if sm.TempC != nil {
				temp = *sm.TempC
			}
		}

		// Worst signal wins: failing hardware outranks a full disk.
		switch {
		case sm != nil && !sm.Passed:
			d.State, d.Detail = "CRIT", "SMART health check FAILED"
		case bad > 0:
			d.State, d.Detail = "CRIT", fmt.Sprintf("%d bad sector(s) — replace this drive", bad)
		case float64(temp) >= t.DriveTempC.Crit:
			d.State, d.Detail = "CRIT", fmt.Sprintf("overheating: %d°C", temp)
		case raidDegraded(s.Mdstat, spec.Device):
			d.State, d.Detail = "DEGRADED", "RAID mirror degraded"
		case float64(temp) >= t.DriveTempC.Warn:
			d.State, d.Detail = "DEGRADED", fmt.Sprintf("running warm: %d°C", temp)
		case used >= t.DrivePct.Crit:
			d.State, d.Detail = "DEGRADED", fmt.Sprintf("nearly full: %.0f%% used", used)
		case used >= t.DrivePct.Warn:
			d.State, d.Detail = "DEGRADED", fmt.Sprintf("filling up: %.0f%% used", used)
		default:
			d.State = "OK"
			free := fmt.Sprintf("%.0f GB", *d.FreeGB)
			if *d.FreeGB >= 1000 {
				free = fmt.Sprintf("%.2f TB", *d.FreeGB/1000)
			}
			d.Detail = free + " free"
			if temp > 0 {
				d.Detail += fmt.Sprintf(" · %d°C", temp)
			}
		}
		out = append(out, d)
	}
	return out
}

// --- Volumes ---------------------------------------------------------------

func (b *Builder) volumes(ctx context.Context) []Volume {
	out := []Volume{}
	if b.Kube == nil {
		return out
	}
	var claims kube.PVCList
	if err := b.Kube.Get(ctx, "/api/v1/persistentvolumeclaims", &claims); err != nil {
		b.logf("listing PVCs failed", "err", err)
		return out
	}
	for _, c := range claims.Items {
		ns := c.Metadata.Namespace
		if b.Cfg.Excluded(ns) {
			continue
		}
		phase := c.Status.Phase
		if phase == "" {
			phase = "Unknown"
		}
		// A claim held by a finalizer still reads Bound; the timestamp tells.
		if c.Metadata.DeletionTimestamp != nil {
			phase = "Terminating"
		}
		capB, capOK := ParseQuantity(c.Status.Capacity["storage"])
		reqB, reqOK := ParseQuantity(c.Spec.Resources.Requests["storage"])

		v := Volume{ID: ns + "/" + c.Metadata.Name, Name: c.Metadata.Name, Namespace: ns, Phase: phase}
		if capOK {
			v.CapacityGi = ptr(round1(capB / (1 << 30)))
		}
		if reqOK {
			v.RequestedGi = ptr(round1(reqB / (1 << 30)))
		}
		if c.Spec.VolumeName != "" {
			v.Volume = ptr(c.Spec.VolumeName)
		}
		switch phase {
		case "Bound":
			v.State, v.Detail = "OK", "bound"
			if capOK {
				v.Detail = fmt.Sprintf("%.0f Gi bound", capB/(1<<30))
			}
		case "Pending":
			v.State, v.Detail = "DOWN", "pending — no volume available"
		case "Lost":
			v.State, v.Detail = "DOWN", "backing volume lost"
		case "Terminating":
			v.State, v.Detail = "DOWN", "stuck terminating"
		default:
			v.State, v.Detail = "DEGRADED", strings.ToLower(phase)
		}
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		return out[i].Name < out[j].Name
	})
	return out
}

var quantitySuffixes = []struct {
	s string
	m float64
}{
	{"Ki", 1 << 10}, {"Mi", 1 << 20}, {"Gi", 1 << 30}, {"Ti", 1 << 40}, {"Pi", 1 << 50},
	{"k", 1e3}, {"K", 1e3}, {"M", 1e6}, {"G", 1e9}, {"T", 1e12}, {"P", 1e15},
}

// ParseQuantity converts a Kubernetes quantity ("10Gi", "500M") to bytes.
func ParseQuantity(q string) (float64, bool) {
	q = strings.TrimSpace(q)
	if q == "" {
		return 0, false
	}
	mult := 1.0
	for _, u := range quantitySuffixes {
		if strings.HasSuffix(q, u.s) {
			q, mult = strings.TrimSuffix(q, u.s), u.m
			break
		}
	}
	v, err := strconv.ParseFloat(q, 64)
	if err != nil || v < 0 || math.IsInf(v, 0) || math.IsNaN(v) {
		return 0, false
	}
	return v * mult, true
}

// --- helpers ---------------------------------------------------------------

func usedPct(m snapshot.Mount) float64 {
	return round1(float64(m.TotalBytes-m.FreeBytes) * 100 / float64(m.TotalBytes))
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

func ptr[T any](v T) *T { return &v }
