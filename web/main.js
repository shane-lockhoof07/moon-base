import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  STATE_STYLE, HOST, HOST_STYLE, evaluateHost, fetchStatus, isLocal, esc, releaseHTML,
  AGENT_STYLE, agentState, agentPose,
} from './services.js';
import { createVisitor, updateVisitor } from './aliens.js';
import { createKeeper, updateKeeper, updateSocial, setPanicLevel } from './characters.js';
import { createPadStructures } from './buildings.js';
import {
  createSatellite, updateSatellite, createSatelliteLabel, updateSatelliteLabel,
} from './satellites.js';
import { createSilo, updateSilo, placeSilos } from './silos.js';
import { batchStatic, LiveBatch } from './batch.js';
import { LampField } from './lamps.js';
import { framePacer } from './pace.js';
import {
  createGround, createHabitat, createHub, updateHub,
  createHubLabel, updateHubLabel, createStarfield, createEarth, computePlots,
  seatOnSurface, surfaceY, HUB_PAD_R, boardRadius,
} from './base.js';

// Populated from the API before the scene is built. Without an API it is
// demo data locally, and an empty "status unavailable" board anywhere else.
const STATUS = await fetchStatus();
const SERVICES = STATUS.apps;
Object.assign(HOST, STATUS.host);

// One satellite per physical disk. Falls back to placeholders if the poller
// predates the drives field.
const VOLUMES = STATUS.volumes ?? [];

// One satellite per physical disk, as configured on the API.
const DRIVES = STATUS.drives ?? [];

// AI model endpoints, drawn as visiting aliens.
const AGENTS = STATUS.agents ?? [];
document.getElementById('subtitle').textContent = HOST.name;

// ?lite=1 is for a slow screen that is on all day, such as a Raspberry Pi on
// the wall: fewer frames, and plainer edges, shadows and panels.
const LITE = new URLSearchParams(location.search).get('lite') === '1';
document.documentElement.classList.toggle('lite', LITE);

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LITE });
renderer.setPixelRatio(LITE ? 1 : Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = LITE ? THREE.BasicShadowMap : THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;    // see frame()

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05060a);
scene.fog = new THREE.Fog(0x05060a, 80, 180);

scene.matrixWorldAutoUpdate = false;    // tick() does it, before the instances are copied

const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 400);
camera.position.set(22, 17, 25);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 6;
controls.maxDistance = 120;
controls.maxPolarAngle = Math.PI / 2.12;  // never dip below the surface
controls.target.set(0, 1.2, 0);

// ---- Lighting: harsh sun + cool fill, the way an airless body reads.
scene.add(new THREE.AmbientLight(0x33405c, 1.5));
const sun = new THREE.DirectionalLight(0xfff2dd, 2.6);
sun.position.set(24, 30, 14);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(LITE ? 1024 : 2048);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 140;
const S = 40;
Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S });
sun.shadow.bias = -0.0006;
scene.add(sun);
scene.add(new THREE.HemisphereLight(0x4a5b80, 0x6b6560, 0.7));

// ---- Build the world.
scene.add(createStarfield());
scene.add(createEarth());
const BOARD_R = boardRadius(SERVICES.length);
const ground = createGround(BOARD_R + 10);
scene.add(ground);

const hub = createHub();
scene.add(hub);
const hubLabel = createHubLabel();
scene.add(hubLabel);

const plots = computePlots(SERVICES);

const keepers = [];
const habitats = [];
const pickTargets = [];

SERVICES.forEach((service, i) => {
  const plot = plots[i];

  const hab = createHabitat(service, plot);
  // Buildings ride on the habitat group, so they inherit its surface seating.
  hab.add(createPadStructures(service, plot));
  seatOnSurface(hab, plot.x, plot.z);
  scene.add(hab);
  habitats.push(hab);

  const keeper = createKeeper(service);
  keeper.position.set(plot.x, 0, plot.z + 0.8);
  scene.add(keeper);
  keeper.userData.plot = plot;
  keepers.push(keeper);

  // Invisible cylinder per plot, so clicks are easy to hit.
  const pick = new THREE.Mesh(
    new THREE.CylinderGeometry(plot.radius + 0.8, plot.radius + 0.8, 3.5, 12),
    new THREE.MeshBasicMaterial({ visible: false })
  );
  pick.position.set(plot.x, surfaceY(Math.hypot(plot.x, plot.z)) + 1.75, plot.z);
  pick.userData.service = service;
  scene.add(pick);
  pickTargets.push(pick);
});

// --- Storage silos, standing on their namespace's tiles.
const silos = [];
for (const spot of placeSilos(VOLUMES, plots, SERVICES)) {
  // Colour comes from any service in the same namespace, so a silo always
  // matches the tiles it stands on.
  const sibling = SERVICES.find(x => (x.namespace ?? x.blurb) === spot.volume.namespace);
  const silo = createSilo(spot.volume, sibling?.color ?? 0x8d929e, Math.random);
  seatOnSurface(silo, spot.x, spot.z);
  scene.add(silo);
  silos.push(silo);
}

// --- Drive satellites, orbiting the moon.
const satellites = DRIVES.map((drive, i) => {
  const sat = createSatellite(drive, i);
  const label = createSatelliteLabel();
  sat.add(label);
  sat.userData.label = label;
  scene.add(sat);
  return sat;
});

// --- Visiting aliens, one saucer per AI model endpoint.
const visitors = AGENTS.map(agent => {
  const v = createVisitor(agent);
  scene.add(v);
  pickTargets.push(v.userData.pick);
  return v;
});

// Hub pick target, so clicking the centre shows host health.
const hubPick = new THREE.Mesh(
  new THREE.CylinderGeometry(HUB_PAD_R, HUB_PAD_R, 4, 16),
  new THREE.MeshBasicMaterial({ visible: false })
);
hubPick.position.y = 2;
hubPick.userData.host = true;
scene.add(hubPick);
pickTargets.push(hubPick);

// ---- Draw it in few calls: what never moves is merged, and what does is
// drawn as instances of a few shapes. See batch.js and lamps.js.
for (const m of batchStatic([ground, ...habitats, ...silos])) scene.add(m);
const live = new LiveBatch([...habitats, ...silos, ...keepers, ...satellites, ...visitors]);
for (const m of live.meshes) scene.add(m);

for (const h of habitats) h.userData.lamp?.position.applyMatrix4(h.matrixWorld);
const lamps = new LampField(habitats.map(h => h.userData.lamp).filter(Boolean),
  renderer.capabilities.maxVertexUniforms);
scene.traverse(o => { if (o.material?.isMeshStandardMaterial) lamps.apply(o.material); });

// ---- HUD rosters.
const ORDER = { DOWN: 0, DEGRADED: 1, OFFLINE: 2, RUNNING: 3 };

const appRows = document.getElementById('appRows');
const roster = appRows;   // click handling below expects this name

// Grouped by namespace, worst state first within each group, and groups
// ordered by their worst member so problems surface at the top.
function renderRoster() {
  const groups = new Map();
  for (const s of SERVICES) {
    const ns = s.namespace ?? s.blurb ?? '';
    if (!groups.has(ns)) groups.set(ns, []);
    groups.get(ns).push(s);
  }

  const worst = list => Math.min(...list.map(s => ORDER[s.state] ?? 9));
  const ordered = [...groups.entries()]
    .sort((a, b) => worst(a[1]) - worst(b[1]) || a[0].localeCompare(b[0]));

  const visitorRows = AGENTS.length ? `<div class="group">
      <div class="ns"><span class="sw" style="background:#7fd67a"></span>visitors (AI)
        <span class="n">${AGENTS.length}</span></div>
      ${AGENTS.map(a => {
        const st = AGENT_STYLE[agentState(a)];
        return `<button class="row" data-agent="${esc(a.id)}">
          <span class="dot" style="background:${st.dot}"></span>
          <span class="nm">${esc(a.name)}</span>
          <span class="st">${st.label}</span>
        </button>`;
      }).join('')}
    </div>` : '';

  appRows.innerHTML = visitorRows + ordered.map(([ns, list]) => {
    const swatch = '#' + (list[0].color ?? 0x888888).toString(16).padStart(6, '0');
    const rows = [...list]
      .sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || a.name.localeCompare(b.name))
      .map(s => {
        const st = STATE_STYLE[s.state];
        return `<button class="row" data-id="${esc(s.id)}">
          <span class="dot" style="background:${st.dot}"></span>
          <span class="nm">${esc(s.name)}</span>
          <span class="st">${st.label}</span>
        </button>`;
      }).join('');
    return `<div class="group">
      <div class="ns"><span class="sw" style="background:${swatch}"></span>${esc(ns)}
        <span class="n">${list.length}</span></div>
      ${rows}
    </div>`;
  }).join('');
}
renderRoster();

document.getElementById('appCount').textContent = `${SERVICES.length}`;

function focusService(id) {
  const i = SERVICES.findIndex(s => s.id === id);
  if (i < 0) return;
  const p = plots[i];
  // Ease the orbit target onto the chosen habitat.
  flyTo.set(p.x, 1.4, p.z);
  flying = true;
  showCard(SERVICES[i]);
  for (const el of roster.querySelectorAll('.row')) el.classList.toggle('on', el.dataset.id === id);
}

roster.addEventListener('click', e => {
  const row = e.target.closest('.row');
  if (row?.dataset.agent) focusAgent(row.dataset.agent);
  else if (row) focusService(row.dataset.id);
});

// ---- Drive demo controls.
//
// A local-only affordance for previewing the failure modes. It is hidden on
// the Pi, where the satellites should only ever show what the drives are
// actually doing — a control that can make a healthy drive look like it is on
// fire has no place on the real dashboard.
//
// "Local" means served from localhost or a file:// URL, or run with
// ?demo=1 appended for a deliberate preview.
const DRIVE_STATES = ['OK', 'DEGRADED', 'CRIT', 'DOWN'];
let driveOverride = false;

const IS_LOCAL = isLocal(location) || new URLSearchParams(location.search).has('demo');

const drivesEl = document.getElementById('drives');
if (!IS_LOCAL) drivesEl.remove();

function renderDriveControls() {
  if (!IS_LOCAL) return;
  drivesEl.innerHTML = `
    <div class="hdr"><span>Drives</span>
      <span class="${driveOverride ? 'demo' : 'live'}">${driveOverride ? 'demo override' : 'live'}</span>
    </div>
    ${DRIVES.map(d => `<div class="drv">
      <span class="nm">${esc(d.name)}</span>
      ${DRIVE_STATES.map(st => `<button data-drive="${esc(d.id)}" data-state="${st}"
        class="${d.state === st ? 'on' : ''}">${st === 'DEGRADED' ? 'SPARK' : st === 'CRIT' ? 'FIRE' : st}</button>`).join('')}
    </div>`).join('')}
    ${driveOverride ? '<button class="reset" data-reset="1">back to live data</button>' : ''}`;
}
renderDriveControls();

if (IS_LOCAL) drivesEl.addEventListener('click', e => {
  const reset = e.target.closest('[data-reset]');
  if (reset) {
    driveOverride = false;
    fetchStatus().then(doc => { if (doc.live) applyStatus(doc); renderDriveControls(); });
    return;
  }
  const b = e.target.closest('button[data-drive]');
  if (!b) return;
  const drive = DRIVES.find(d => d.id === b.dataset.drive);
  if (!drive) return;
  driveOverride = true;
  drive.state = b.dataset.state;
  renderDriveControls();
});

// ---- Collapsible list panels.
for (const h of document.querySelectorAll('h3[data-toggle]')) {
  h.addEventListener('click', () => {
    document.getElementById(h.dataset.toggle).classList.toggle('closed');
  });
}

// ---- Detail card.
const card = document.getElementById('card');
function showCard(s) {
  const st = STATE_STYLE[s.state];
  card.innerHTML = `<h2>${esc(s.name)}</h2>
    <div class="sub">${esc(s.blurb)}</div>
    <div class="badge"><span class="dot" style="background:${st.dot}"></span>${st.label}</div>
    <div class="detail">${esc(s.detail)}</div>`;
  card.classList.add('show');
}
function focusAgent(id) {
  const v = visitors.find(x => x.userData.agent.id === id);
  if (!v) return;
  const a = v.userData.agent;
  const st = AGENT_STYLE[agentState(a)];
  const models = (a.models ?? []).length ? a.models.join(', ') : 'none loaded';
  card.innerHTML = `<h2>${esc(a.name)}</h2>
    <div class="sub">${a.kind === 'cloud' ? 'Cloud model' : 'Local model'} · visitor</div>
    <div class="badge"><span class="dot" style="background:${st.dot}"></span>${st.label}</div>
    <div class="rows">
      <div class="kv"><span>Models</span><span>${esc(models)}</span></div>
      <div class="kv"><span>Working for</span><span>${esc(a.visiting || '—')}</span></div>
      <div class="kv"><span>Failed jobs</span><span>${esc(a.failed ?? 0)}</span></div>
    </div>
    <div class="detail">${esc(a.detail)}</div>`;
  card.classList.add('show');
  const p = v.userData.pos;
  if (p) { flyTo.set(p.x, 1.4, p.z); flying = true; }
  for (const el of roster.querySelectorAll('.row')) el.classList.toggle('on', el.dataset.agent === id);
}

function showHostCard() {
  const h = evaluateHost(HOST);
  const st = HOST_STYLE[h.level];
  const dot = '#' + st.color.toString(16).padStart(6, '0');
  const rows = [
    ['CPU temp', HOST.tempC == null ? '—' : `${HOST.tempC.toFixed(0)}\u00B0C`],
    ['Memory', HOST.memPct == null ? '—' : `${HOST.memPct}%`],
    ['Boot drive', HOST.diskPct == null ? '—' : `${HOST.diskPct}%`],
    ['Uptime', HOST.uptime ?? '—'],
  ].map(([k, v]) => `<div class="kv"><span>${k}</span><span>${esc(v)}</span></div>`).join('');

  card.innerHTML = `<h2>${esc(HOST.name)}</h2>
    <div class="sub">Host</div>
    <div class="badge"><span class="dot" style="background:${dot}"></span>${st.label}</div>
    <div class="rows">${rows}</div>
    ${h.problems.length ? `<div class="detail">${h.problems.map(esc).join('<br>')}</div>` : ''}`;
  card.classList.add('show');
  flyTo.set(0, 1.4, 0);
  flying = true;
  for (const el of roster.querySelectorAll('.row')) el.classList.remove('on');
}

card.addEventListener('click', () => card.classList.remove('show'));

// ---- Click to select a habitat.
const ray = new THREE.Raycaster();
const ndc = new THREE.Vector2();
canvas.addEventListener('pointerdown', e => {
  ndc.x = (e.clientX / innerWidth) * 2 - 1;
  ndc.y = -(e.clientY / innerHeight) * 2 + 1;
  ray.setFromCamera(ndc, camera);
  const hit = ray.intersectObjects(pickTargets, false)[0];
  if (!hit) return;
  if (hit.object.userData.host) showHostCard();
  else if (hit.object.userData.agent) focusAgent(hit.object.userData.agent.id);
  else focusService(hit.object.userData.service.id);
});

// ---- When to draw. The board itself moves slowly, so 30 frames a second is
// plenty; while the camera moves, every frame the screen can show is drawn.
// Shadows only move with the keepers and follow at half that rate.
const pace = framePacer(LITE ? { fps: 12, shadowFps: 6 } : { fps: 30, shadowFps: 15 });
controls.addEventListener('change', () => pace.moved(performance.now()));

// ---- Camera fly-to.
const flyTo = new THREE.Vector3();
let flying = false;

// ---- Resize.
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', () => { resize(); pace.force(); });
resize();

// ---- Live refresh: re-poll and update states in place.
const REFRESH_MS = 10000;

function applyStatus(doc) {
  Object.assign(HOST, doc.host);

  // Update volume state in place; the silos read these objects directly.
  if (Array.isArray(doc.volumes)) {
    for (const silo of silos) {
      const next = doc.volumes.find(v => v.id === silo.userData.volume.id);
      if (next) Object.assign(silo.userData.volume, next);
    }
  }

  // Update drive state in place; the satellites read these objects directly.
  // Skipped while a demo override is active.
  if (Array.isArray(doc.drives) && !driveOverride) {
    for (const sat of satellites) {
      const next = doc.drives.find(d => d.id === sat.userData.drive.id);
      if (next) Object.assign(sat.userData.drive, next);
    }
  }

  // Agents update in place; a different set of agents rebuilds the board.
  const nextAgents = Array.isArray(doc.agents) ? doc.agents : [];
  if (nextAgents.map(a => a.id).join() !== AGENTS.map(a => a.id).join()) {
    console.info('[moon-base] AI visitors changed, reloading');
    location.reload();
    return;
  }
  let agentsChanged = false;
  for (const a of AGENTS) {
    const next = nextAgents.find(x => x.id === a.id);
    if (next.state !== a.state || next.visiting !== a.visiting || next.failed !== a.failed) agentsChanged = true;
    Object.assign(a, next);
  }

  // Match incoming apps to the pads already on the board by id. A service that
  // appears or disappears needs a rebuild, which is a page reload — states
  // change far more often than the roster does.
  const byId = new Map(doc.apps.map(a => [a.id, a]));
  let changed = false;
  for (const s of SERVICES) {
    const next = byId.get(s.id);
    if (!next || next.state === s.state) continue;
    s.state = next.state;
    s.detail = next.detail;
    changed = true;
  }

  // Compare identities, not just counts: a swap keeps the count the same but
  // still needs the board rebuilt. Namespace moves matter too, since they
  // change the tile grouping.
  const sameRoster =
    doc.apps.length === SERVICES.length &&
    SERVICES.every(s => {
      const next = byId.get(s.id);
      return next && (next.namespace ?? next.blurb) === (s.namespace ?? s.blurb);
    });
  if (!sameRoster) {
    console.info('[moon-base] app roster changed, reloading');
    location.reload();
    return;
  }
  if (changed || agentsChanged) refreshRoster();
}

function refreshRoster() {
  // Re-render rather than patching in place: a state change can reorder both
  // the rows inside a group and the groups themselves.
  const on = appRows.querySelector('.row.on');
  const selected = on?.dataset.id, selAgent = on?.dataset.agent;
  renderRoster();
  const el = selected ? appRows.querySelector(`.row[data-id="${CSS.escape(selected)}"]`)
    : selAgent ? appRows.querySelector(`.row[data-agent="${CSS.escape(selAgent)}"]`) : null;
  if (el) el.classList.add('on');
}

// A note under the title says when the board is not showing real, live data.
function setNote(text) {
  const el = document.getElementById('note');
  el.textContent = text;
  el.hidden = !text;
}
// Only touched when it changes, so an opened notice stays open.
let shownRelease = '';
function showRelease(r) {
  const html = releaseHTML(r);
  if (html === shownRelease) return;
  shownRelease = html;
  const el = document.getElementById('release');
  el.innerHTML = html;
  el.hidden = !html;
}
showRelease(STATUS.release);
setNote(STATUS.demo ? 'demo — made-up data'
  : STATUS.live ? '' : 'status unavailable — retrying');

if (STATUS.live || !STATUS.demo) {
  // A hidden page isn't drawn (the browser stops the frames), so it doesn't
  // ask either; it catches up as soon as it is shown again.
  const refresh = async () => {
    if (document.hidden) return;
    const doc = await fetchStatus();
    if (doc.live && !STATUS.live) {
      // The API came back: rebuild the board from real data.
      location.reload();
      return;
    }
    if (doc.live) {
      setNote(doc.demo ? 'demo — made-up data' : '');
      showRelease(doc.release);
      applyStatus(doc);
    } else if (STATUS.live) {
      setNote('status unavailable — retrying');
    }
  };
  setInterval(refresh, REFRESH_MS);
  document.addEventListener('visibilitychange', refresh);
}

// ---- Main loop.
const clock = new THREE.Clock();
function frame(now) {
  requestAnimationFrame(frame);
  const due = pace.due(now);
  if (!due) return;
  renderer.shadowMap.needsUpdate = due.shadows;
  tick();
}
function tick() {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  // Host health drives the dome, its warning text, and how urgently the
  // keepers move — evaluate it once, before anything that reads it.
  const health = evaluateHost(HOST);
  setPanicLevel(health.level);

  for (const silo of silos) updateSilo(silo, t, dt);

  for (const sat of satellites) {
    updateSatellite(sat, t, dt);
    updateSatelliteLabel(sat.userData.label, sat.userData.drive);
  }

  visitors.forEach((v, i) => {
    updateVisitor(v, agentPose(v.userData.agent, i, plots, SERVICES, BOARD_R), t, dt, i);
  });

  // Pair up nearby keepers into conversations before moving anyone.
  updateSocial(keepers, t);

  for (const k of keepers) {
    updateKeeper(k, t, dt, k.userData.plot);
    // updateKeeper works in a flat XZ plane; project the result onto the
    // curved surface so keepers follow the moon rather than float over it.
    const bob = k.position.y;
    seatOnSurface(k, k.position.x, k.position.z);
    k.position.y += bob;
  }

  // Habitat domes breathe gently when healthy.
  for (const h of habitats) {
    const s = h.userData.service;
    if (s.state === 'RUNNING' && h.userData.lamp) {
      h.userData.lamp.intensity = 4.4 + Math.sin(t * 1.5 + h.position.x) * 0.9;
    } else if (s.state === 'DEGRADED' && h.userData.lamp) {
      h.userData.lamp.intensity = 3 + Math.abs(Math.sin(t * 4)) * 3.4;
    }
  }

  lamps.update();

  updateHub(hub, health, HOST_STYLE, t);
  updateHubLabel(hubLabel, health, HOST_STYLE);

  if (flying) {
    controls.target.lerp(flyTo, Math.min(1, dt * 3.4));
    if (controls.target.distanceTo(flyTo) < 0.04) flying = false;
  }

  controls.update();
  scene.updateMatrixWorld();
  live.sync();
  // three.js uploads instances once per frame number, and counts a shadow pass
  // towards the next frame. Without this the keepers would lag every time the
  // shadows had been redrawn.
  renderer.info.render.frame++;
  renderer.render(scene, camera);
}
frame(performance.now());

// Expose for quick console tinkering while designing.
window.MOON = { scene, camera, controls, keepers, habitats, visitors, AGENTS, SERVICES, HOST, evaluateHost };
