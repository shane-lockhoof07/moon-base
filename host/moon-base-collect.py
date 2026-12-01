#!/usr/bin/env python3
"""Moon Base host collector.

Gathers the facts about this machine that a pod could only read with host
mounts or the Docker socket, and pushes them to the Moon Base API:

    CPU temperature, memory, uptime       /proc, /sys
    usage of the configured mount points  statvfs
    RAID state                            /proc/mdstat
    containers outside Kubernetes         the Docker socket, read-only calls
    SMART health of the data disks        smartctl, every SMART_EVERY seconds

It runs as a small root service on the host (see moon-base-collect.service),
so the API pod needs no host access at all. Standard library only.

    moon-base-collect.py            loop forever, posting every INTERVAL seconds
    moon-base-collect.py --print    print one snapshot and exit (no token needed)

Settings come from the environment (the service reads /etc/moon-base/collector.env):

    MOON_BASE_URL         the API's ingest URL, e.g. http://10.43.200.10/api/ingest
    MOON_BASE_TOKEN_FILE  file holding the bearer token (default /etc/moon-base/token)
    MOUNTS                space-separated mount points to report (default "/")
    SMART_DEVICES         disks for SMART, e.g. "sda sdb" (default: none)
    INTERVAL              seconds between posts (default 15)
    SMART_EVERY           seconds between SMART reads (default 900)
"""

import http.client
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone

PROC = os.environ.get("PROC_ROOT", "/proc")
SYS = os.environ.get("SYS_ROOT", "/sys")
DOCKER_SOCK = os.environ.get("DOCKER_SOCK", "/var/run/docker.sock")
SMARTCTL = os.environ.get("SMARTCTL", "/usr/sbin/smartctl")

MAX_CONTAINERS = 200
MAX_MDSTAT = 8 * 1024


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- Host ------------------------------------------------------------------

def read_temp():
    try:
        with open(f"{SYS}/class/thermal/thermal_zone0/temp") as f:
            return round(int(f.read().strip()) / 1000.0, 1)
    except (OSError, ValueError):
        return None


def read_mem():
    info = {}
    try:
        with open(f"{PROC}/meminfo") as f:
            for line in f:
                key, _, rest = line.partition(":")
                parts = rest.split()
                if parts:
                    info[key] = int(parts[0])
    except (OSError, ValueError):
        return 0, 0
    total = info.get("MemTotal", 0)
    return total, min(info.get("MemAvailable", 0), total)


def read_uptime():
    try:
        with open(f"{PROC}/uptime") as f:
            return float(f.read().split()[0])
    except (OSError, ValueError, IndexError):
        return 0.0


def read_mdstat():
    try:
        with open(f"{PROC}/mdstat") as f:
            return f.read(MAX_MDSTAT)
    except OSError:
        return ""


def read_mounts(paths, is_mount=os.path.ismount):
    """Usage of each configured mount point that is actually mounted. An
    unmounted directory would report the root filesystem's numbers instead,
    so it is left out and the board shows the drive as not mounted."""
    out = []
    for p in paths:
        if p != "/" and not is_mount(p):
            continue
        try:
            du = shutil.disk_usage(p)  # free = space available to non-root
        except OSError:
            continue
        out.append({"path": p, "totalBytes": du.total, "freeBytes": min(du.free, du.total)})
    return out


# --- Docker ----------------------------------------------------------------

class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path, timeout=5):
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self):
        s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        s.settimeout(self.timeout)
        s.connect(self._path)
        self.sock = s


def read_docker(sock_path=DOCKER_SOCK):
    """Name, state and status of every container, through the Engine API's
    read-only list call. None if Docker could not be asked."""
    if not os.path.exists(sock_path):
        return None
    conn = _UnixHTTPConnection(sock_path)
    try:
        conn.request("GET", "/containers/json?all=1")
        resp = conn.getresponse()
        if resp.status != 200:
            return None
        items = json.loads(resp.read(4 * 1024 * 1024))
    except (OSError, ValueError, http.client.HTTPException):
        return None
    finally:
        conn.close()
    out = []
    for c in items[:MAX_CONTAINERS]:
        names = c.get("Names") or ["?"]
        out.append({
            "name": names[0].lstrip("/")[:128] or "?",
            "state": str(c.get("State", ""))[:32],
            "status": str(c.get("Status", ""))[:128],
        })
    return out


# --- SMART -----------------------------------------------------------------

def parse_smart(raw):
    """The handful of fields the board uses, from `smartctl -H -A -j`."""
    try:
        d = json.loads(raw)
    except ValueError:
        return None
    attrs = {}
    for a in (d.get("ata_smart_attributes", {}) or {}).get("table", []) or []:
        attrs[a.get("id")] = (a.get("raw", {}) or {}).get("value")
    hours = attrs.get(9)
    return {
        "passed": bool((d.get("smart_status", {}) or {}).get("passed", True)),
        "tempC": (d.get("temperature", {}) or {}).get("current"),
        "reallocated": attrs.get(5),
        "pending": attrs.get(197),
        "uncorrectable": attrs.get(198),
        # Some firmware packs extra data into the high bits of power-on hours.
        "hours": (hours & 0xFFFFFFFF) if isinstance(hours, int) else None,
    }


def read_smart(devices):
    out = {}
    for dev in devices:
        if not dev.isalnum() or not os.path.exists(f"/dev/{dev}"):
            continue
        try:
            p = subprocess.run([SMARTCTL, "-H", "-A", "-j", f"/dev/{dev}"],
                               capture_output=True, text=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            out[dev] = None
            continue
        # The exit code is a bitfield: bits 0-1 mean the device could not be
        # read at all. Higher bits are real SMART failures with valid JSON.
        out[dev] = None if (p.returncode & 3) or not p.stdout else parse_smart(p.stdout)
    return out


# --- Snapshot and posting ---------------------------------------------------

class Collector:
    def __init__(self, env):
        self.mounts = env.get("MOUNTS", "/").split()
        self.smart_devices = env.get("SMART_DEVICES", "").split()
        self.smart_every = float(env.get("SMART_EVERY", "900"))
        self.smart = {}
        self.smart_at = None
        self._smart_read = None  # monotonic time of the last SMART read

    def refresh_smart(self):
        """SMART changes over days, so it is read every SMART_EVERY seconds
        and resent with every snapshot (the API keeps nothing on restart)."""
        if not self.smart_devices:
            return
        if self._smart_read is not None and time.monotonic() - self._smart_read < self.smart_every:
            return
        self.smart = read_smart(self.smart_devices)
        self.smart_at = now_iso()
        self._smart_read = time.monotonic()

    def snapshot(self):
        self.refresh_smart()
        total, avail = read_mem()
        return {
            "version": 1,
            "collectedAt": now_iso(),
            "tempC": read_temp(),
            "memTotalKB": total,
            "memAvailableKB": avail,
            "uptimeSec": read_uptime(),
            "mounts": read_mounts(self.mounts),
            "mdstat": read_mdstat(),
            "docker": read_docker(),
            "smart": self.smart,
            "smartAt": self.smart_at,
        }


def post(url, token, doc):
    req = urllib.request.Request(
        url, data=json.dumps(doc, separators=(",", ":")).encode(), method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status


def main(argv):
    env = os.environ
    collector = Collector(env)
    if "--print" in argv:
        print(json.dumps(collector.snapshot(), indent=2))
        return 0

    url = env.get("MOON_BASE_URL", "")
    if not url.startswith(("http://", "https://")):
        print("MOON_BASE_URL must be an http(s) URL", file=sys.stderr)
        return 2
    try:
        with open(env.get("MOON_BASE_TOKEN_FILE", "/etc/moon-base/token")) as f:
            token = f.read().strip()
    except OSError as exc:
        print(f"cannot read the token file: {exc}", file=sys.stderr)
        return 2
    interval = max(5.0, float(env.get("INTERVAL", "15")))

    stop = []
    signal.signal(signal.SIGTERM, lambda *_: stop.append(1))
    print(f"posting to {url} every {interval:.0f}s", flush=True)
    failing = False
    while not stop:
        started = time.monotonic()
        try:
            post(url, token, collector.snapshot())
            if failing:
                print("posting again", flush=True)
            failing = False
        except Exception as exc:  # noqa: BLE001 - log once per outage, keep going
            if not failing:
                print(f"post failed: {exc}", flush=True)
            failing = True
        time.sleep(max(0.0, interval - (time.monotonic() - started)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
