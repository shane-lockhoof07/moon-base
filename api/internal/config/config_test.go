package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, body string) string {
	p := filepath.Join(t.TempDir(), "c.json")
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestDefaultsAreValid(t *testing.T) {
	if err := Default().Validate(); err != nil {
		t.Fatal(err)
	}
	c, err := Load("")
	if err != nil || c.HostName != "raspberrypi" || !c.Excluded("kube-system") || c.Excluded("books") {
		t.Fatalf("%+v %v", c, err)
	}
}

func TestLoadOverridesOnlyWhatIsGiven(t *testing.T) {
	c, err := Load(write(t, `{"hostName":"pi","drives":[{"id":"media1","label":"Media 1","mount":"/mnt/media1","device":"sda"}],
	  "thresholds":{"tempC":{"warn":65,"crit":75}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if c.HostName != "pi" || len(c.Drives) != 1 || c.Thresholds.TempC.Warn != 65 || c.Thresholds.MemPct.Crit != 92 {
		t.Errorf("%+v", c)
	}
}

func TestLoadRejects(t *testing.T) {
	for name, body := range map[string]string{
		"bad json":     `{`,
		"empty host":   `{"hostName":""}`,
		"bad id":       `{"drives":[{"id":"Media 1","label":"x","mount":"/m","device":"sda"}]}`,
		"duplicate":    `{"drives":[{"id":"a","label":"x","mount":"/m","device":"sda"},{"id":"a","label":"y","mount":"/n","device":"sdb"}]}`,
		"relative":     `{"drives":[{"id":"a","label":"x","mount":"m","device":"sda"}]}`,
		"bad device":   `{"drives":[{"id":"a","label":"x","mount":"/m","device":"/dev/sda"}]}`,
		"warn > crit":  `{"thresholds":{"memPct":{"warn":95,"crit":90}}}`,
		"zero max age": `{"snapshotMaxAgeSec":0}`,
	} {
		if _, err := Load(write(t, body)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Load(filepath.Join(t.TempDir(), "missing.json")); err == nil || !strings.Contains(err.Error(), "missing") {
		t.Errorf("missing file: %v", err)
	}
}
