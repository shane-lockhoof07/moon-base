// Package snapshot is what the host collector pushes: the facts about the Pi
// that a pod could only read with host mounts or the Docker socket.
//
// The collector runs on the host as root (see host/); the API keeps only the
// latest snapshot, in memory. Everything here is validated and bounded, since
// it arrives over the network.
package snapshot

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"
)

const (
	MaxBytes      = 64 << 10 // a real snapshot is about 2 KB
	maxContainers = 200
	maxMounts     = 64
	maxSmart      = 32
	maxMdstat     = 8 << 10
	maxName       = 128
)

type Mount struct {
	Path       string `json:"path"`
	TotalBytes uint64 `json:"totalBytes"`
	FreeBytes  uint64 `json:"freeBytes"` // available to unprivileged users
}

type Container struct {
	Name   string `json:"name"`
	State  string `json:"state"`  // running, exited, restarting, …
	Status string `json:"status"` // "Up 3 days (healthy)"
}

// Smart is the handful of SMART fields the board uses, per disk.
type Smart struct {
	Passed        bool   `json:"passed"`
	TempC         *int64 `json:"tempC"`
	Reallocated   *int64 `json:"reallocated"`
	Pending       *int64 `json:"pending"`
	Uncorrectable *int64 `json:"uncorrectable"`
	Hours         *int64 `json:"hours"`
}

type Snapshot struct {
	Version     int       `json:"version"`
	CollectedAt time.Time `json:"collectedAt"`
	TempC       *float64  `json:"tempC"`
	MemTotalKB  uint64    `json:"memTotalKB"`
	MemAvailKB  uint64    `json:"memAvailableKB"`
	UptimeSec   float64   `json:"uptimeSec"`
	Mounts      []Mount   `json:"mounts"` // "/" is the boot drive
	Mdstat      string    `json:"mdstat"`
	// Docker is nil when Docker could not be asked, which differs from "no
	// containers".
	Docker  []Container       `json:"docker"`
	Smart   map[string]*Smart `json:"smart"` // a nil entry: the disk could not be read
	SmartAt *time.Time        `json:"smartAt"`
}

// Decode reads and validates one snapshot.
func Decode(r io.Reader) (*Snapshot, error) {
	dec := json.NewDecoder(io.LimitReader(r, MaxBytes+1))
	dec.DisallowUnknownFields()
	var s Snapshot
	if err := dec.Decode(&s); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	if dec.More() {
		return nil, errors.New("trailing data")
	}
	return &s, s.validate()
}

func (s *Snapshot) validate() error {
	switch {
	case s.Version != 1:
		return fmt.Errorf("version %d: want 1", s.Version)
	case s.CollectedAt.IsZero():
		return errors.New("collectedAt missing")
	case len(s.Mounts) > maxMounts:
		return errors.New("too many mounts")
	case len(s.Docker) > maxContainers:
		return errors.New("too many containers")
	case len(s.Smart) > maxSmart:
		return errors.New("too many SMART entries")
	case len(s.Mdstat) > maxMdstat:
		return errors.New("mdstat too long")
	case s.MemAvailKB > s.MemTotalKB:
		return errors.New("memAvailableKB exceeds memTotalKB")
	}
	for _, m := range s.Mounts {
		if len(m.Path) == 0 || len(m.Path) > maxName || m.Path[0] != '/' || m.FreeBytes > m.TotalBytes {
			return fmt.Errorf("mount %q invalid", m.Path)
		}
	}
	for _, c := range s.Docker {
		if c.Name == "" || len(c.Name) > maxName || len(c.State) > 32 || len(c.Status) > maxName {
			return fmt.Errorf("container %q invalid", c.Name)
		}
	}
	for dev := range s.Smart {
		if dev == "" || len(dev) > 16 {
			return fmt.Errorf("SMART device %q invalid", dev)
		}
	}
	return nil
}

func (s *Snapshot) Mount(path string) (Mount, bool) {
	for _, m := range s.Mounts {
		if m.Path == path {
			return m, true
		}
	}
	return Mount{}, false
}

// Store holds the latest snapshot. The receive time is ours, not the
// collector's, so a host with a wrong clock cannot keep stale data alive.
type Store struct {
	mu       sync.RWMutex
	snap     *Snapshot
	received time.Time
}

func (st *Store) Put(s *Snapshot, now time.Time) {
	st.mu.Lock()
	st.snap, st.received = s, now
	st.mu.Unlock()
}

// Latest returns the snapshot if it is younger than maxAge, else nil.
func (st *Store) Latest(now time.Time, maxAge time.Duration) *Snapshot {
	st.mu.RLock()
	defer st.mu.RUnlock()
	if st.snap == nil || now.Sub(st.received) > maxAge {
		return nil
	}
	return st.snap
}
