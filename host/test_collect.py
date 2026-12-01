"""Tests for the host collector, against a fake /proc, /sys, Docker socket and
smartctl. Linux only (AF_UNIX); run with:  python3 -m unittest host/test_collect.py
"""

import http.server
import importlib.util
import json
import os
import socketserver
import stat
import tempfile
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(env):
    """Import the collector fresh, with module-level paths from env."""
    old = {k: os.environ.get(k) for k in env}
    os.environ.update(env)
    try:
        spec = importlib.util.spec_from_file_location("collect", HERE / "moon-base-collect.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


SMART_JSON = {
    "smart_status": {"passed": True},
    "temperature": {"current": 41},
    "ata_smart_attributes": {"table": [
        {"id": 5, "raw": {"value": 0}},
        {"id": 9, "raw": {"value": (7 << 32) | 28074}},
        {"id": 197, "raw": {"value": 2}},
        {"id": 198, "raw": {"value": 0}},
    ]},
}


class DockerHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        self.server.paths.append(self.path)
        body = json.dumps([
            {"Names": ["/photos_server"], "State": "running", "Status": "Up 3 days (healthy)"},
            {"Names": ["/photos_db"], "State": "exited", "Status": "Exited (0) 2 hours ago"},
        ]).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *a):
        pass


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def get_request(self):
        req, _ = super().get_request()
        return req, ("local", 0)


class IngestHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):  # noqa: N802
        n = int(self.headers["Content-Length"])
        self.server.got.append((self.headers["Authorization"], self.headers["Content-Type"],
                                json.loads(self.rfile.read(n))))
        self.send_response(204)
        self.end_headers()

    def log_message(self, *a):
        pass


class CollectorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        proc, sysd = root / "proc", root / "sys" / "class" / "thermal" / "thermal_zone0"
        proc.mkdir()
        sysd.mkdir(parents=True)
        (proc / "meminfo").write_text("MemTotal:  8000000 kB\nMemFree: 100 kB\nMemAvailable:  4000000 kB\n")
        (proc / "uptime").write_text("6414420.53 25000000.00\n")
        (proc / "mdstat").write_text("md0 : active raid1 sdb2[1] sda2[0]\n      [2/2] [UU]\n")
        (sysd / "temp").write_text("51234\n")

        # A fake smartctl: prints SMART_JSON for sda, fails to open sdb.
        smartctl = root / "smartctl"
        (root / "smart.json").write_text(json.dumps(SMART_JSON))
        smartctl.write_text(
            "#!/bin/sh\ncase \"$4\" in *sda) cat %s; exit 0;; *) exit 2;; esac\n" % (root / "smart.json"))
        smartctl.chmod(smartctl.stat().st_mode | stat.S_IEXEC)
        self.calls = root / "calls"

        self.sock = str(root / "docker.sock")
        self.docker = UnixServer(self.sock, DockerHandler)
        self.docker.paths = []
        threading.Thread(target=self.docker.serve_forever, daemon=True).start()

        self.mod = load({"PROC_ROOT": str(proc), "SYS_ROOT": str(root / "sys"),
                         "DOCKER_SOCK": self.sock, "SMARTCTL": str(smartctl)})

    def tearDown(self):
        self.docker.shutdown()
        self.docker.server_close()
        self.tmp.cleanup()

    def test_host_readings(self):
        m = self.mod
        self.assertEqual(m.read_temp(), 51.2)
        self.assertEqual(m.read_mem(), (8000000, 4000000))
        self.assertAlmostEqual(m.read_uptime(), 6414420.53)
        self.assertIn("[UU]", m.read_mdstat())

    def test_missing_files_do_not_crash(self):
        m = load({"PROC_ROOT": "/nonexistent", "SYS_ROOT": "/nonexistent", "DOCKER_SOCK": "/nonexistent"})
        self.assertIsNone(m.read_temp())
        self.assertEqual(m.read_mem(), (0, 0))
        self.assertEqual(m.read_uptime(), 0.0)
        self.assertEqual(m.read_mdstat(), "")
        self.assertIsNone(m.read_docker())

    def test_mounts_skip_unmounted(self):
        data = self.tmp.name  # stands in for a mounted data drive
        got = self.mod.read_mounts(["/", data, "/mnt/not-mounted", "/missing"],
                                   is_mount=lambda p: p in (data, "/missing"))
        self.assertEqual([g["path"] for g in got], ["/", data])
        self.assertTrue(all(0 <= g["freeBytes"] <= g["totalBytes"] for g in got))

    def test_docker_uses_read_only_list_call(self):
        got = self.mod.read_docker()
        self.assertEqual(self.docker.paths, ["/containers/json?all=1"])
        self.assertEqual(got[0], {"name": "photos_server", "state": "running", "status": "Up 3 days (healthy)"})
        self.assertEqual(len(got), 2)

    def test_smart(self):
        if not Path("/dev/sda").exists():
            # read_smart only reads disks that exist; parse the output directly.
            got = {"sda": self.mod.parse_smart(json.dumps(SMART_JSON))}
        else:
            got = self.mod.read_smart(["sda"])
        self.assertEqual(got["sda"], {"passed": True, "tempC": 41, "reallocated": 0, "pending": 2,
                                      "uncorrectable": 0, "hours": 28074})
        self.assertIsNone(self.mod.parse_smart("not json"))
        # Odd device names are never passed to smartctl.
        self.assertEqual(self.mod.read_smart(["../etc/passwd", "sda;rm"]), {})

    def test_snapshot_reads_smart_once_per_period(self):
        c = self.mod.Collector({"MOUNTS": "/", "SMART_DEVICES": "sda", "SMART_EVERY": "900"})
        reads = []
        self.mod.read_smart = lambda devs: reads.append(devs) or {"sda": None}
        s1 = c.snapshot()
        s2 = c.snapshot()
        self.assertEqual(len(reads), 1)
        self.assertEqual(s1["smartAt"], s2["smartAt"])
        self.assertEqual(s2["smart"], {"sda": None})
        self.assertEqual(s1["version"], 1)
        self.assertEqual(s1["mounts"][0]["path"], "/")
        self.assertEqual(len(s1["docker"]), 2)

    def test_no_smart_devices(self):
        s = self.mod.Collector({}).snapshot()
        self.assertEqual(s["smart"], {})
        self.assertIsNone(s["smartAt"])

    def test_post(self):
        srv = http.server.HTTPServer(("127.0.0.1", 0), IngestHandler)
        srv.got = []
        threading.Thread(target=srv.handle_request, daemon=True).start()
        status = self.mod.post(f"http://127.0.0.1:{srv.server_port}/api/ingest", "tok", {"version": 1})
        srv.server_close()
        self.assertEqual(status, 204)
        self.assertEqual(srv.got, [("Bearer tok", "application/json", {"version": 1})])


if __name__ == "__main__":
    unittest.main()
