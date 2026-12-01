package snapshot

import (
	"strings"
	"testing"
	"time"
)

func TestStoreAge(t *testing.T) {
	var st Store
	t0 := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	if st.Latest(t0, time.Minute) != nil {
		t.Fatal("empty store returned a snapshot")
	}
	// The collector's clock is ignored: age counts from when we received it.
	s := &Snapshot{Version: 1, CollectedAt: t0.Add(-24 * time.Hour)}
	st.Put(s, t0)
	if st.Latest(t0.Add(59*time.Second), time.Minute) != s {
		t.Error("fresh snapshot missing")
	}
	if st.Latest(t0.Add(61*time.Second), time.Minute) != nil {
		t.Error("stale snapshot returned")
	}
}

func TestDecodeLimits(t *testing.T) {
	base := `{"version":1,"collectedAt":"2026-12-01T00:00:00Z","memTotalKB":1,"memAvailableKB":1,`
	for name, tail := range map[string]string{
		"no time":        `"x":1}`,
		"relative mount": `"mounts":[{"path":"mnt","totalBytes":1,"freeBytes":0}]}`,
		"empty name":     `"docker":[{"name":"","state":"running","status":""}]}`,
		"long device":    `"smart":{"` + strings.Repeat("a", 17) + `":null}}`,
	} {
		if _, err := Decode(strings.NewReader(base + tail)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	s, err := Decode(strings.NewReader(base + `"smart":{"sda":null},"docker":null}`))
	if err != nil || s.Docker != nil || s.Smart["sda"] != nil {
		t.Errorf("valid snapshot: %v %+v", err, s)
	}
}
