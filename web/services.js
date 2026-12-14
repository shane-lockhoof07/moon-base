// The board's data: the API's status document, plus demo data for when there
// is no API to ask (the page opened from disk, or a local preview).

// ---------------------------------------------------------------------------
// What the service states mean.
//
// RUNNING   every expected replica is ready and the health endpoint answers.
// DEGRADED  the service is reachable but not fully well. Any of:
//             - some but not all replicas ready (e.g. 2/3)
//             - restarts climbing recently (a crashloop in progress)
//             - health endpoint slow or failing while the pod reports Running
//           This is the state worth surfacing: "up" dashboards miss it.
// DOWN      expected to run, but no replica is ready / health check fails.
// OFFLINE   deliberately not running (scaled to 0). Not a fault.
//
// The DEGRADED rule is evaluated by the poller; see evaluateService().
// ---------------------------------------------------------------------------

// How recently a restart still counts as "something is wrong right now".
export const RESTART_WINDOW_MIN = 30;

// Derive a service state from raw poller facts.
//   ready / desired  — replica counts from the k3s API
//   restartsRecent   — restarts within RESTART_WINDOW_MIN
//   healthy          — HTTP health probe result (null = not checked)
export function evaluateService({ desired, ready, restartsRecent = 0, healthy = null }) {
  if (desired === 0) return 'OFFLINE';        // intentionally scaled down
  if (ready === 0) return 'DOWN';             // should be up, nothing is
  if (ready < desired) return 'DEGRADED';     // partial availability
  if (healthy === false) return 'DEGRADED';   // pod up, app not answering
  if (restartsRecent > 0) return 'DEGRADED';  // crashlooping right now
  return 'RUNNING';
}

export const STATE_STYLE = {
  RUNNING:  { label: 'Running',  dot: '#5bc98a' },
  DEGRADED: { label: 'Degraded', dot: '#e0a13a' },
  OFFLINE:  { label: 'Offline',  dot: '#6b7280' },
  DOWN:     { label: 'Down',     dot: '#e05f5f' },
};

// ---------------------------------------------------------------------------
// Host health — the central dome.
//
// Thresholds are anchored to real Pi 5 behaviour:
//   temp   soft-throttle begins at 80C, hard-throttle at 85C
//   memory pressure matters well before 100%, since k3s has no swap headroom
//   disk   the boot NVMe; ext4 degrades badly past ~90% full
// ---------------------------------------------------------------------------

export const HOST_THRESHOLDS = {
  tempC:   { warn: 70,  crit: 80 },
  memPct:  { warn: 80,  crit: 92 },
  diskPct: { warn: 80,  crit: 90 },
};

// Live values are written here by the API on every refresh. These defaults
// only apply before the first answer, or with demo data.
export const HOST = {
  name: 'moon-base',
  tempC: null,
  memPct: null,
  diskPct: null,
  uptime: null,
};

// Evaluate host metrics into an overall level plus human-readable problems.
// Returns { level: 'OK'|'WARN'|'CRIT', problems: string[] }.
//
// The API evaluates the host itself (with the deployment's own thresholds,
// and problems the numbers cannot show, such as a silent host collector), so
// its verdict wins when there is one.
export function evaluateHost(host = HOST, th = HOST_THRESHOLDS) {
  if (['OK', 'WARN', 'CRIT'].includes(host.level) && Array.isArray(host.problems)) {
    return { level: host.level, problems: host.problems };
  }
  const problems = [];
  let level = 'OK';
  const bump = l => { if (l === 'CRIT' || (l === 'WARN' && level === 'OK')) level = l; };

  const check = (value, t, fmt) => {
    if (value == null) return;
    if (value >= t.crit) { bump('CRIT'); problems.push(fmt('CRIT', t.crit)); }
    else if (value >= t.warn) { bump('WARN'); problems.push(fmt('WARN', t.warn)); }
  };

  check(host.tempC, th.tempC, (lvl, lim) =>
    lvl === 'CRIT'
      ? `CPU ${host.tempC.toFixed(0)}\u00B0C — throttling (limit ${lim}\u00B0C)`
      : `CPU running hot: ${host.tempC.toFixed(0)}\u00B0C`);

  check(host.memPct, th.memPct, (lvl, lim) =>
    lvl === 'CRIT'
      ? `Memory critical: ${host.memPct}% used`
      : `Memory high: ${host.memPct}% used`);

  check(host.diskPct, th.diskPct, (lvl, lim) =>
    lvl === 'CRIT'
      ? `Boot drive nearly full: ${host.diskPct}%`
      : `Boot drive filling: ${host.diskPct}% used`);

  return { level, problems };
}

export const HOST_STYLE = {
  OK:   { color: 0x5bc98a, label: 'All systems nominal' },
  WARN: { color: 0xe0a13a, label: 'Needs attention' },
  CRIT: { color: 0xe05f5f, label: 'Urgent' },
};

// ---------------------------------------------------------------------------
// Demo data: a larger fleet than the real Pi runs, for testing how the scene
// scales. Deterministic, so the demo looks the same on every reload.
// ---------------------------------------------------------------------------

function demoRng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5;  x >>>= 0;
    return x / 4294967296;
  };
}

const APP_NAMES = [
  'immich', 'jellyfin', 'finance', 'hsa', 'pi-storage', 'mealie',
  'grafana', 'prometheus', 'loki', 'traefik', 'registry', 'vaultwarden',
  'paperless', 'navidrome', 'audiobookshelf', 'calibre', 'kavita', 'wallabag',
  'freshrss', 'miniflux', 'gitea', 'drone', 'woodpecker', 'renovate',
  'homebridge', 'zigbee2mqtt', 'node-red', 'esphome', 'frigate', 'scrypted',
  'uptime-kuma', 'gatus', 'speedtest', 'adguard', 'unbound', 'wireguard',
  'nextcloud', 'syncthing', 'restic', 'duplicati', 'minio', 'garage',
  'postgres', 'redis', 'influxdb', 'mosquitto', 'jupyter', 'code-server',
  'ollama', 'searxng',
];

const DEMO_NAMESPACES = [
  'media', 'finance', 'storage', 'home', 'observability', 'data',
];

const PALETTE = [
  0x4fa3d1, 0x9b6dd6, 0x5bc98a, 0xe0a13a, 0xd1685f, 0xc45fa0,
  0x5fb0c4, 0x8a7fd6, 0x6fc46f, 0xd48a4a, 0xcf6b8a, 0x7c9fd6,
];

// Weighted so most things are healthy — a wall of red is not a useful demo.
function pickState(rng, weights) {
  const r = rng();
  let acc = 0;
  for (const [state, w] of weights) { acc += w; if (r < acc) return state; }
  return weights[weights.length - 1][0];
}

export function makeDemoServices(count = 50) {
  const rng = demoRng(0x5eed);
  return Array.from({ length: count }, (_, i) => {
    const name = APP_NAMES[i % APP_NAMES.length] + (i >= APP_NAMES.length ? `-${Math.floor(i / APP_NAMES.length) + 1}` : '');
    const state = i === 1 ? 'OFFLINE' : pickState(rng, [
      ['RUNNING', 0.74], ['DEGRADED', 0.14], ['DOWN', 0.06], ['OFFLINE', 0.06],
    ]);
    // Group demo apps into a handful of namespaces, so the fallback exercises
    // the same grouping the live data uses.
    const ns = DEMO_NAMESPACES[i % DEMO_NAMESPACES.length];
    return {
      id: name,
      name: name.replace(/(^|-)([a-z])/g, (m, a, b) => a + b.toUpperCase()),
      namespace: ns,
      blurb: ns,
      state,
      color: PALETTE[DEMO_NAMESPACES.indexOf(ns) % PALETTE.length],
      detail: state === 'OFFLINE' ? 'scaled to 0 replicas'
            : state === 'DOWN' ? 'no replicas ready'
            : state === 'DEGRADED' ? '1/2 replicas ready'
            : 'healthy',
    };
  });
}

// ---------------------------------------------------------------------------
// Live data.
//
// Fetches the API's status document. When there is no API, what happens
// depends on where the page runs:
//   - opened from disk or a local preview: demo data, so the scene renders
//   - anywhere else: an empty board marked "status unavailable". Made-up data
//     on a real dashboard would be worse than none.
// ---------------------------------------------------------------------------

// Same-origin: the UI is served at <prefix>/ and the API is proxied at
// <prefix>/api/, so this resolves correctly wherever the app is mounted.
// Resolved lazily so the module can still be imported outside a browser.
export function statusUrl() {
  return new URL('api/status', document.baseURI).href;
}

export function isLocal(loc) {
  return loc.protocol === 'file:' || ['localhost', '127.0.0.1', '::1', '[::1]', ''].includes(loc.hostname);
}

export function offlineDoc(local) {
  if (local) {
    return {
      live: false, demo: true,
      host: { ...HOST, name: 'demo', tempC: 52, memPct: 44, diskPct: 31, uptime: '41d 3h', level: 'OK', problems: [] },
      apps: makeDemoServices(18),
      drives: [
        { id: 'disk1', name: 'Disk 1', state: 'OK', usedPct: 59.7, freeGB: 1210, totalGB: 3000, detail: '1.21 TB free · 41°C' },
        { id: 'disk2', name: 'Disk 2', state: 'OK', usedPct: 20.5, freeGB: 2385, totalGB: 3000, detail: '2.38 TB free · 43°C' },
      ],
      volumes: [],
      agents: [
        { id: 'claude', name: 'Claude', kind: 'cloud', state: 'IDLE', models: ['claude-opus-5-5'], visiting: '', failed: 0, detail: 'waiting for work' },
        { id: 'pc-ollama', name: 'PC (Ollama)', kind: 'local', state: 'WORKING', models: ['qwen3.5:9b'], visiting: DEMO_NAMESPACES[0], failed: 1, detail: 'working for ' + DEMO_NAMESPACES[0] + ' (sort) · 1 failed' },
      ],
    };
  }
  return {
    live: false, demo: false,
    host: { ...HOST, level: 'WARN', problems: ['Status unavailable: the API is not answering'] },
    apps: [], drives: [], volumes: [], agents: [],
  };
}

export async function fetchStatus({ timeoutMs = 5000, fetchImpl = fetch, loc = location } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(statusUrl(), { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`status ${r.status}`);
    const doc = await r.json();
    if (!Array.isArray(doc.apps)) throw new Error('malformed status document');
    return { ...doc, live: true, demo: doc.demo === true };
  } catch (err) {
    console.warn('[moon-base] status unavailable:', err.message);
    return offlineDoc(isLocal(loc));
  } finally {
    clearTimeout(timer);
  }
}

// The board's own version, and how to get a newer one, as HTML.
export function releaseHTML(r) {
  if (!r?.version) return '';
  if (!r.latest) return `<span class="v">${esc(r.version)}</span>`;
  const link = (url, text) => /^https:\/\//.test(url ?? '') ? `<a href="${esc(url)}" target="_blank" rel="noreferrer">${text}</a>` : '';
  return `<details><summary>${esc(r.latest)} is available</summary>
    This is ${esc(r.version)}.${r.command ? ` On the server, run:<code>${esc(r.command)}</code>` : ' '}
    ${[link(r.notes_url, 'What changed'), link(r.guide_url, 'How to update')].filter(Boolean).join(' · ')}</details>`;
}

// Text from the API goes into HTML templates; escape it all the same.
export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

// ---------------------------------------------------------------------------
// AI agents: model endpoints, drawn as visiting aliens in saucers.
//
//   WORKING   landed beside the app it works for, alien out, beam on
//   IDLE      hovering over the base
//   WAKING    coming down out of the sky
//   ASLEEP    parked high above the edge of the base, lights dim
//   OFFLINE   (a cloud model with no key) parked, dark
//   DOWN      sitting grey on the ground at the edge
// Anything unknown is drawn as DOWN.
// ---------------------------------------------------------------------------
export const AGENT_STYLE = {
  WORKING: { label: 'Working', dot: '#7be38b' },
  IDLE:    { label: 'Idle',    dot: '#7fb3e6' },
  WAKING:  { label: 'Waking',  dot: '#e6d27f' },
  ASLEEP:  { label: 'Asleep',  dot: '#6b7385' },
  OFFLINE: { label: 'Off',     dot: '#4b5160' },
  DOWN:    { label: 'Down',    dot: '#e36b6b' },
};

export function agentState(agent) {
  return AGENT_STYLE[agent?.state] ? agent.state : 'DOWN';
}

// Where an agent's saucer should be. `plots`/`services` are the board's;
// `index` spreads several agents apart; `boardR` is the board's radius.
// Returns { mode, x, z, alt }: mode is landed | hover | parked | grounded,
// alt the height above the surface.
export function agentPose(agent, index, plots, services, boardR) {
  const st = agentState(agent);
  // A fixed bearing per agent, so it always parks in the same place.
  const ang = Math.PI * 0.25 + index * 2.1;
  const edge = boardR + 3.5;
  if (st === 'WORKING' && agent.visiting) {
    const i = services.findIndex(s => (s.namespace ?? s.blurb) === agent.visiting);
    if (i >= 0) {
      const p = plots[i];
      // Beside the habitat, on the side away from the hub.
      const d = Math.hypot(p.x, p.z) || 1;
      const off = (p.radius ?? 2) + 2.2;
      return { mode: 'landed', x: p.x + (p.x / d) * off + index * 0.6, z: p.z + (p.z / d) * off, alt: 0.55 };
    }
  }
  if (st === 'WORKING' || st === 'IDLE') {
    return { mode: 'hover', x: Math.cos(ang) * boardR * 0.45, z: Math.sin(ang) * boardR * 0.45, alt: 9 + index * 1.6 };
  }
  if (st === 'WAKING') {
    return { mode: 'hover', x: Math.cos(ang) * edge, z: Math.sin(ang) * edge, alt: 6 };
  }
  if (st === 'DOWN') {
    return { mode: 'grounded', x: Math.cos(ang) * edge, z: Math.sin(ang) * edge, alt: 0.45 };
  }
  return { mode: 'parked', x: Math.cos(ang) * (edge + 4), z: Math.sin(ang) * (edge + 4), alt: 16 };
}
