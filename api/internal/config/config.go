// Package config loads the board's settings: which host it describes, which
// drives to draw, and the thresholds that turn numbers into states.
//
// Settings come from an optional JSON file (CONFIG_FILE), so a deployment can
// describe its own disks without rebuilding; anything missing keeps its default.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"time"
)

// Drive is one physical disk drawn as a satellite.
type Drive struct {
	ID     string `json:"id"`     // stable key, e.g. "media1"
	Label  string `json:"label"`  // shown on the board
	Mount  string `json:"mount"`  // its data partition's mount point
	Device string `json:"device"` // kernel name for SMART and mdstat, e.g. "sda"
}

// Pair is a warn/crit threshold.
type Pair struct {
	Warn float64 `json:"warn"`
	Crit float64 `json:"crit"`
}

type Thresholds struct {
	TempC      Pair `json:"tempC"`      // CPU; the Pi 5 soft-throttles at 80
	MemPct     Pair `json:"memPct"`     // memory used
	DiskPct    Pair `json:"diskPct"`    // the boot drive
	DrivePct   Pair `json:"drivePct"`   // a data drive
	DriveTempC Pair `json:"driveTempC"` // spinning disks
}

type Config struct {
	HostName          string     `json:"hostName"`
	ExcludeNamespaces []string   `json:"excludeNamespaces"`
	RestartWindowMin  float64    `json:"restartWindowMin"`
	Drives            []Drive    `json:"drives"`
	Thresholds        Thresholds `json:"thresholds"`
	// A host snapshot older than this is treated as missing.
	SnapshotMaxAgeSec float64 `json:"snapshotMaxAgeSec"`
	// SMART data older than this is ignored rather than shown as current.
	SmartMaxAgeMin float64 `json:"smartMaxAgeMin"`
}

func Default() Config {
	return Config{
		HostName:          "raspberrypi",
		ExcludeNamespaces: []string{"kube-system", "kube-public", "kube-node-lease"},
		RestartWindowMin:  30,
		Thresholds: Thresholds{
			TempC:      Pair{70, 80},
			MemPct:     Pair{80, 92},
			DiskPct:    Pair{80, 90},
			DrivePct:   Pair{80, 92},
			DriveTempC: Pair{50, 60},
		},
		SnapshotMaxAgeSec: 120,
		SmartMaxAgeMin:    60,
	}
}

var (
	idRe     = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
	deviceRe = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}$`)
)

// Load reads path over the defaults. An empty path means defaults only.
func Load(path string) (Config, error) {
	c := Default()
	if path == "" {
		return c, nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	return c, c.Validate()
}

func (c Config) Validate() error {
	if c.HostName == "" || len(c.HostName) > 64 {
		return errors.New("hostName: 1-64 characters")
	}
	if len(c.Drives) > 16 {
		return errors.New("drives: at most 16")
	}
	seen := map[string]bool{}
	for i, d := range c.Drives {
		switch {
		case !idRe.MatchString(d.ID):
			return fmt.Errorf("drives[%d].id %q: lowercase letters, digits, dashes", i, d.ID)
		case seen[d.ID]:
			return fmt.Errorf("drives[%d].id %q: duplicate", i, d.ID)
		case d.Label == "" || len(d.Label) > 40:
			return fmt.Errorf("drives[%d].label: 1-40 characters", i)
		case len(d.Mount) == 0 || d.Mount[0] != '/':
			return fmt.Errorf("drives[%d].mount: an absolute path", i)
		case !deviceRe.MatchString(d.Device):
			return fmt.Errorf("drives[%d].device %q: a kernel name like sda", i, d.Device)
		}
		seen[d.ID] = true
	}
	for name, p := range map[string]Pair{
		"tempC": c.Thresholds.TempC, "memPct": c.Thresholds.MemPct,
		"diskPct": c.Thresholds.DiskPct, "drivePct": c.Thresholds.DrivePct,
		"driveTempC": c.Thresholds.DriveTempC,
	} {
		if p.Warn <= 0 || p.Crit < p.Warn {
			return fmt.Errorf("thresholds.%s: need 0 < warn <= crit", name)
		}
	}
	if c.SnapshotMaxAgeSec <= 0 || c.SmartMaxAgeMin <= 0 || c.RestartWindowMin <= 0 {
		return errors.New("snapshotMaxAgeSec, smartMaxAgeMin and restartWindowMin must be positive")
	}
	return nil
}

func (c Config) SnapshotMaxAge() time.Duration {
	return time.Duration(c.SnapshotMaxAgeSec * float64(time.Second))
}

func (c Config) SmartMaxAge() time.Duration {
	return time.Duration(c.SmartMaxAgeMin * float64(time.Minute))
}

func (c Config) RestartWindow() time.Duration {
	return time.Duration(c.RestartWindowMin * float64(time.Minute))
}

func (c Config) Excluded(ns string) bool {
	for _, x := range c.ExcludeNamespaces {
		if x == ns {
			return true
		}
	}
	return false
}
