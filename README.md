# Moon Base

A 3D status board for a homelab. Every app running on the machine is a
habitat on the moon, looked after by a small keeper whose behaviour shows how
that app is doing. The hub in the middle is the host itself, satellites are the
disks, and silos are the persistent volumes.

Built for a Raspberry Pi 5 running k3s, with a few things in Docker beside it.

![The board, with demo data](docs/images/board.png)

## What it shows

- **Apps**, found automatically: every Deployment in Kubernetes (outside
  `kube-system`) and every Docker container, grouped and coloured by
  namespace. Deploy something new and a habitat appears.
- **Host health** on the hub: CPU temperature, memory, boot-drive usage and
  uptime, with the problems spelled out.
- **Disks** as satellites: space used and free, SMART health, and RAID state.
- **Volumes** as silos: one per PersistentVolumeClaim, by phase.

| App state | Keeper | Habitat |
|---|---|---|
| `RUNNING` | walks around, bright eyes, steady green bulb | lit, gently breathing glow |
| `DEGRADED` | slower, dimmer eyes, slight slump, amber pulse | agitated flicker |
| `DOWN` | stands still, slumped, red pulse | dark |
| `OFFLINE` | stands still, dark eyes, grey bulb | unlit dome |

`DEGRADED` is the state that "up/down" dashboards miss: some replicas not
ready, a container restarting within the last 30 minutes, or a failing Docker
health check. `OFFLINE` means deliberately scaled to zero, which is not a fault.

| Disk look | State | Triggered by |
|---|---|---|
| clean orbit | `OK` | mounted, healthy, below every threshold |
| **sparking** | `DEGRADED` | RAID mirror degraded or rebuilding · ≥80% full · ≥50 °C |
| **on fire** | `CRIT` | SMART health FAILED · any bad sector · ≥60 °C |
| **crashed** | `DOWN` | not mounted, or no data from the host |

Sparking means "plan for this"; on fire means "act now". The most valuable
signal is **pending sectors**: a non-zero count often shows up weeks before a
drive fails, while capacity and mount checks still look fine.

## How it works

```
 host (root, systemd)                          Kubernetes, namespace moon-base
┌──────────────────────┐   POST /api/ingest   ┌───────────────────────────────┐
│ moon-base-collect    │ ───────────────────▶ │ api (Go, uid 65532)           │
│  /proc, /sys, statvfs│   bearer token,      │  + list deployments/pods/PVCs │
│  Docker socket (list)│   ClusterIP only     │    from the Kubernetes API    │
│  smartctl (15 min)   │                      │                               │
└──────────────────────┘                      │ frontend (nginx, uid 101)     │
                                   browser ──▶│  static Three.js scene        │
                                              │  /moon-base/api/ -> api       │
                                              └───────────────────────────────┘
```

Reading a machine's health takes root: SMART needs raw disk access, Docker's
socket is root-only, and a pod would need the host's `/`, `/proc` and `/sys`
mounted. Instead of giving a web-facing pod any of that, a small **host
collector** does the reading and pushes a few kilobytes of facts to the API
every 15 seconds. The pods get **no host access of any kind**, so the
namespace enforces Pod Security `restricted`.

- **`host/moon-base-collect.py`**: a standard-library Python service, run by
  systemd as root but otherwise locked down (read-only filesystem, no new
  privileges, 64 MB). It asks Docker only for the container list, and never
  passes an unexpected device name to `smartctl`.
- **`api/`**: Go, standard library only, on a distroless image with a read-only
  root filesystem. It validates every snapshot (size, shape, bounds) and checks
  the token in constant time. Its ServiceAccount may only `list` Deployments,
  Pods and PVCs: no Secrets, no logs, no exec, no writes. It keeps the latest
  snapshot in memory; a snapshot older than two minutes counts as missing, and
  the hub then says the collector has stopped reporting.
- **`web/`**: the scene, with no build step. Three.js comes from npm (pinned
  and integrity-checked) and is served by the same nginx: nothing loads from a
  CDN, and a strict Content-Security-Policy allows only the page's own scripts.
  nginx refuses `/api/ingest`, so ingest is reachable only from the node.
- **NetworkPolicies**: deny by default. The frontend can reach the API; the
  API can reach the Kubernetes API; the node can reach the API. Nothing
  reaches the internet or the LAN.

There is no sign-in: the board is meant for a private network (a LAN or a
tailnet), and it shows only names and health, never data from inside the apps.

## Try it

```bash
docker compose up        # made-up data
# open http://localhost:8080/moon-base/
```

Or serve the scene alone, which shows demo data because there is no API:

```bash
cd web && npm ci && npm run vendor && python3 -m http.server 8765
# open http://localhost:8765/
```

Demo data appears only on `localhost` or from a file. On a real host, if the
API stops answering, the board says "status unavailable" and comes back on its
own.

On a slow screen that is on all day, such as a Raspberry Pi on the wall, open
the board with `?lite=1`: 12 frames a second instead of 30, with plainer edges,
shadows and panels.

Locally (and with `?demo=1`) a panel in the corner previews each disk state.

## Deploy on k3s

On the node:

1. **Secret.** Create the ingest token (`deploy/k8s/secrets.example.yaml`).
2. **Overlay.** Point a kustomize overlay at `deploy/k8s/base` to set your
   hostname, your drives (`moon-base-config`), and a fixed `clusterIP` for the
   `api` Service, so the collector's URL never changes.
3. **Deploy.** Check out a release (`git checkout v1.0.0`), then
   `deploy/k8s-update.sh --version v1.0.0 --overlay path/to/overlay` applies the
   manifests and runs its images from ghcr.io.
4. **Collector.** Copy `host/collector.env.example`, set `MOON_BASE_URL` to
   `http://<clusterIP>:8080/api/ingest`, your `MOUNTS` and `SMART_DEVICES`,
   then `printf '%s' "$TOKEN" | sudo host/install.sh collector.env`.

`deploy/k8s/demo/demo.yaml` is a separate public demo: `DEMO=1`, no
ServiceAccount token, no Secret, no ingest, nothing reachable.

### Settings

`moon-base-config` (`config.json`), all optional:

| Key | Default | Meaning |
|---|---|---|
| `hostName` | `raspberrypi` | shown on the board |
| `drives` | none | `[{id, label, mount, device}]`, one satellite each |
| `excludeNamespaces` | `kube-system`, `kube-public`, `kube-node-lease` | hidden |
| `restartWindowMin` | `30` | how recent a restart must be to count as DEGRADED |
| `thresholds.tempC` | `70` / `80` | °C (warn / crit); the Pi 5 throttles at 80 |
| `thresholds.memPct` | `80` / `92` | % memory used |
| `thresholds.diskPct` | `80` / `90` | % of the boot drive used |
| `thresholds.drivePct` | `80` / `92` | % of a data drive used |
| `thresholds.driveTempC` | `50` / `60` | °C for the disks |
| `snapshotMaxAgeSec` | `120` | older host data counts as missing |
| `smartMaxAgeMin` | `60` | older SMART data is ignored |

The collector (`/etc/moon-base/collector.env`): `MOON_BASE_URL`, `MOUNTS`,
`SMART_DEVICES`, `INTERVAL` (15 s), `SMART_EVERY` (900 s).

## Update

Each [release](https://github.com/shane-lockhoof07/moon-base/releases) comes as two images, `moon-base-api` and `moon-base-web`, always used at the same version,
for PCs and ARM boards. The version that runs is under the title.

There is no sign-in, so there is no Update button. By hand:

- Docker Compose: `git pull`, set `MOONBASE_VERSION` in `.env` (or leave it out for the newest),
  `docker compose pull && docker compose up -d`.
- Kubernetes:
  ```bash
  git fetch --tags && git checkout v1.1.0
  deploy/k8s-update.sh --version v1.1.0 --overlay path/to/overlay
  ```
  Without `--version` the script applies the manifests and keeps the version that runs. If the
  release changed `host/`, run `host/install.sh` again as well.

To be told about new releases, run an [app-updater](https://github.com/shane-lockhoof07/updater)
in the cluster, list the Deployments `api` and `frontend` with
`no_backup`, and give this app Secret `moonbase-updater` with `MOONBASE_UPDATER_URL` and
`MOONBASE_UPDATER_TOKEN`, plus egress to it in your overlay. Set `MOONBASE_UPDATE_COMMAND` to your own
command (`{version}` is filled in) and the notice shows it. The app only reads from the updater;
a Role with only `get` on the Deployments keeps it that way.

## Development

```bash
cd api && go test ./...                         # the API
python3 -m unittest host/test_collect.py        # the collector (Linux)
cd web && npm ci && npm test                    # the scene's data logic and CSP
```

The scene: `web/main.js` (scene, camera, interaction, refresh), `base.js`
(ground, tiles, hub), `characters.js` (keepers), `buildings.js`,
`satellites.js`, `silos.js`, and `services.js` (data, states, demo data).
`window.MOON` is exposed in the console for live tinkering.

**Hex geometry gotcha.** Three.js hex primitives do not share a starting
angle: a 6-sided `CylinderGeometry` puts vertices where a 6-segment
`TorusGeometry` puts edge midpoints, and `SphereGeometry` differs again. The
tile lattice runs along 0/60/120 degrees, so pads use `rotation.y = 0` while
rims and domes use `PI/6`. Getting this wrong rotates the board by 30 degrees.

**Editing the importmap** in `index.html` changes its hash: update
`web/security-headers.conf` (`npm test` prints the value it needs).

## AI visitors (optional)

If you run an AI job hub (such as model-hub), each model endpoint can visit
the base as an alien in a saucer:

- **Working:** it lands beside the habitat of the app whose job it is
  running, steps out and switches on its beam.
- **Idle:** it hovers over the base.
- **Waking:** it comes down from the sky.
- **Asleep:** it parks high and dim.
- **Down:** it sits grey on the ground at the edge.
- A red light blinks under it while it has failed jobs.

Local models are green and cloud models violet. Click a saucer or its row
under "visitors (AI)" for details.

To turn it on, set `AI_SUMMARY_URL` (the hub's `GET /api/summary`) on the API,
and give it a read-only token in Secret `moon-base-ai`, key `AI_TOKEN`. Then
allow the API's egress to the hub in your overlay. The API reads the summary
at most every 15 s. If the hub stops answering, the visitors show "down" after
two minutes. Without it, `agents` is `[]` and no saucers appear. Demo mode
has two visitors that change state every few minutes.

## Ideas

- Optional HTTP health probes per app (catches "pod up, app wedged").

## License

MIT. Three.js is MIT as well (its licence ships in the image).
