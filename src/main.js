import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import './style.css';
import { buildGraph } from './graph.js';
import { buildCity } from './city.js';
import { Traffic, LEVELS } from './traffic.js';
import { Ambulance, PICKUPS, HOSPITALS } from './ambulance.js';

// ------------------------------------------------------------------ scene

const SKY = 0x18203a;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.3;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 700, 2400);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 2, 5000);
camera.position.set(-90, 420, 560);

// Dusk lighting so signals and the ambulance lightbar read clearly.
scene.add(new THREE.HemisphereLight(0xa9bdea, 0x3a332c, 1.7));
const sun = new THREE.DirectionalLight(0xffc995, 2.4);
sun.position.set(-420, 480, 260);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
Object.assign(sun.shadow.camera, { left: -720, right: 720, top: 720, bottom: -720, near: 50, far: 1700 });
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.6;
scene.add(sun);

const graph = buildGraph();
buildCity(scene, graph);
const traffic = new Traffic(graph, scene, { count: 110 });
traffic.simulate(50); // pre-warm so queues already exist at load
const ambulance = new Ambulance(scene, graph, traffic);

// ---------------------------------------------------------------- cameras

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(-30, 0, 10);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.47;
controls.minDistance = 40;
controls.maxDistance = 1800;
controls.update();

const UP = new THREE.Vector3(0, 1, 0);
const rig = {
  mode: 'overview',
  pos: camera.position.clone(),
  tgt: controls.target.clone(),
  fromPos: new THREE.Vector3(),
  fromTgt: new THREE.Vector3(),
  wantPos: new THREE.Vector3(),
  wantTgt: new THREE.Vector3(),
  savedPos: camera.position.clone(),
  savedTgt: controls.target.clone(),
  t: 1, // 0..1 progress of the transition into the current mode
};
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

function setCameraMode(mode, force = false) {
  if (mode === rig.mode && !force) return;
  if (rig.mode === 'overview' && rig.t >= 1) {
    rig.savedPos.copy(camera.position);
    rig.savedTgt.copy(controls.target);
    rig.pos.copy(camera.position);
    rig.tgt.copy(controls.target);
  }
  rig.fromPos.copy(rig.pos);
  rig.fromTgt.copy(rig.tgt);
  rig.t = 0;
  rig.mode = mode;
  controls.enabled = false;
  document.querySelectorAll('#cams button').forEach((b) => b.classList.toggle('on', b.dataset.cam === mode));
  document.getElementById('returnView').hidden = mode !== 'inspect';
  if (mode !== 'inspect') rig.inspect = null;
}

/** Operator clicked a junction: fly to it (and select it in the signal panel). */
function inspectJunction(node) {
  if (rig.mode !== 'inspect') rig.returnMode = rig.mode;
  rig.inspect = node;
  setCameraMode('inspect', true);
  sigJunction.value = node.id;
  buildSignalRows();
  updateHud();
}

function wantedView(time) {
  const p = ambulance.position;
  const f = ambulance.forward;
  if (rig.mode === 'overview') {
    rig.wantPos.copy(rig.savedPos);
    rig.wantTgt.copy(rig.savedTgt);
  } else if (rig.mode === 'follow') {
    // Third-person chase: low behind the ambulance, looking down the road ahead.
    rig.wantPos.copy(p).addScaledVector(f, -25).addScaledVector(UP, 10.5);
    rig.wantTgt.copy(p).addScaledVector(f, 18).addScaledVector(UP, 2);
  } else if (rig.mode === 'inspect') {
    // Operator's close look at one junction, slowly circling.
    rig.wantTgt.copy(rig.inspect.pos);
    rig.wantPos.set(-0.55, 0, 0.84).applyAxisAngle(UP, Math.sin(time * 0.2) * 0.5).multiplyScalar(64)
      .add(rig.inspect.pos).addScaledVector(UP, 52);
  } else {
    const j = ambulance.focusJunction();
    if (j) {
      // Look at the junction from the side the ambulance will arrive on.
      const sway = Math.sin(time * 0.25) * 0.35;
      rig.wantTgt.copy(j.node.pos);
      rig.wantPos.copy(j.lane.dir).applyAxisAngle(UP, sway).multiplyScalar(-58).add(j.node.pos).addScaledVector(UP, 44);
    } else {
      rig.wantTgt.copy(p);
      rig.wantPos.copy(p).addScaledVector(f, -45).addScaledVector(UP, 50);
    }
  }
}

function updateCamera(dt, time) {
  if (rig.mode === 'overview' && rig.t >= 1) {
    controls.update();
    return;
  }
  wantedView(time);
  if (rig.t < 1) {
    rig.t = Math.min(1, rig.t + dt / 1.6);
    const e = ease(rig.t);
    rig.pos.lerpVectors(rig.fromPos, rig.wantPos, e);
    rig.tgt.lerpVectors(rig.fromTgt, rig.wantTgt, e);
    if (rig.t >= 1 && rig.mode === 'overview') {
      controls.target.copy(rig.tgt);
      controls.enabled = true;
    }
  } else {
    const k = 1 - Math.exp(-dt * (rig.mode === 'follow' ? 4.5 : 1.8));
    rig.pos.lerp(rig.wantPos, k);
    rig.tgt.lerp(rig.wantTgt, k);
  }
  camera.position.copy(rig.pos);
  camera.lookAt(rig.tgt);
}

// -------------------------------------------------------------------- HUD

const $ = (id) => document.getElementById(id);
const pickupSel = $('pickup');
const hospitalSel = $('hospital');
const dispatchBtn = $('dispatch');
for (const p of PICKUPS) pickupSel.add(new Option(p.label, p.id));
for (const h of HOSPITALS) hospitalSel.add(new Option(h.label, h.id));

const rows = new Map();
for (const n of graph.junctions) {
  const li = document.createElement('li');
  li.innerHTML =
    '<span class="name"></span><span class="q"></span><span class="chip"></span>' +
    '<button type="button" class="clr">Clear</button><span class="mg" hidden></span>';
  li.firstChild.textContent = n.name;
  li.title = 'Inspect this junction';
  li.addEventListener('click', () => inspectJunction(n));
  // Clear = hold green for the ambulance's approach here; Auto = hand it back.
  li.querySelector('.clr').addEventListener('click', (e) => {
    e.stopPropagation();
    if (ambulance.junctionState(n) === 'manual') ambulance.autoJunction(n);
    else ambulance.clearJunction(n);
    updateHud();
  });
  $('junctions').appendChild(li);
  rows.set(n, li);
}
$('returnView').addEventListener('click', () => setCameraMode(rig.returnMode || 'overview'));

// ---- smart routing

const smartChk = $('smart');
smartChk.addEventListener('change', () => {
  ambulance.setSmartRouting(smartChk.checked);
  updateHud();
});

// ---- driver cab view, SOS requests, hospital pre-alert, mission summary

let sos = null; // junction the driver has asked the operator to clear
let okTimer = 0;
let lastState = 'staged';

$('driverToggle').addEventListener('click', () => {
  const collapsed = $('driver').classList.toggle('collapsed');
  $('driverToggle').setAttribute('aria-expanded', String(!collapsed));
});

function flashOk(text) {
  $('okAlert').textContent = text;
  $('okAlert').hidden = false;
  clearTimeout(okTimer);
  okTimer = setTimeout(() => { $('okAlert').hidden = true; }, 4500);
}

$('sos').addEventListener('click', () => {
  const j = ambulance.nextJunction();
  if (!j) return;
  sos = j.node;
  $('sosText').textContent = `108 Driver requests clearance at ${j.node.name}`;
  $('sosAlert').hidden = false;
  updateHud();
});
$('sosApprove').addEventListener('click', () => {
  if (sos && ambulance.clearJunction(sos)) flashOk(`${sos.name} cleared — green held for the ambulance`);
  sos = null;
  $('sosAlert').hidden = true;
  updateHud();
});
$('sosDismiss').addEventListener('click', () => {
  sos = null;
  $('sosAlert').hidden = true;
  updateHud();
});

$('missionNext').addEventListener('click', () => {
  $('mission').hidden = true;
  ensureSiren();
  ambulance.dispatch();
  updateHud();
});
$('missionClose').addEventListener('click', () => { $('mission').hidden = true; });

function updateDriver() {
  const a = ambulance;
  // A request that is no longer relevant (junction passed, trip over) lapses.
  if (sos && a.junctionState(sos) !== 'ahead' && a.junctionState(sos) !== 'corridor') {
    sos = null;
    $('sosAlert').hidden = true;
  }
  let status = a.corridorStatus();
  if (sos && status.key !== 'granted') status = { key: 'requested', label: 'CLEARANCE REQUESTED…' };
  $('drvStatus').textContent = status.label;
  $('drvStatus').className = 'drv-status ' + status.key;
  const ins = a.instruction();
  $('drvPrimary').textContent = ins.primary;
  $('drvSecondary').textContent = ins.secondary;
  const hospital = a.route[a.route.length - 1].to.name;
  $('drvHospital').textContent = hospital;
  $('drvEta').textContent = a.state === 'arrived' ? 'Arrived' : clockText(a.eta);
  const next = a.nextJunction();
  $('sos').disabled = !(a.state === 'enroute' || a.state === 'pending') || !next || next.manualClear || !!sos;
  $('sos').textContent = next && next.manualClear ? 'Clearance granted' : sos ? 'Request sent to operator…' : 'Request Signal Clear (SOS)';

  // Hospital pre-arrival alert on the final approach.
  const banner = $('hospitalAlert');
  banner.hidden = !a.preArrival;
  if (a.preArrival) banner.textContent = `${hospital} Trauma Bay Notified — ETA < ${Math.max(5, Math.ceil(a.eta / 5) * 5)}s`;

  // Mission summary when the ambulance arrives.
  if (a.state === 'arrived' && lastState !== 'arrived') {
    $('missionRoute').textContent = `${a.route[0].from.name} → ${hospital} · ${distText(a.total)}` + (a.emergency ? ' · emergency run' : ' · routine run');
    $('mTotal').textContent = clockText(a.elapsed);
    $('mDelay').textContent = clockText(a.queueDelay);
    $('mSaved').textContent = clockText(a.timeSaved);
    $('mJunctions').textContent = `${a.junctionsCleared}/${a.junctions.length}`;
    $('mission').hidden = false;
  } else if (a.state !== 'arrived') {
    $('mission').hidden = true;
  }
  lastState = a.state;
}

// ---- emergency mode + siren

const emergencyBtn = $('emergency');
const soundChk = $('sound');
let siren = null;

// Must be created from a user gesture, so it is set up on the first click/keypress.
function ensureSiren() {
  if (siren || !(window.AudioContext || window.webkitAudioContext)) return;
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const osc = ctx.createOscillator();
  const wail = ctx.createOscillator();
  const depth = ctx.createGain();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.value = 960;
  wail.frequency.value = 0.55; // slow rise-and-fall
  depth.gain.value = 340;
  gain.gain.value = 0;
  wail.connect(depth).connect(osc.frequency);
  osc.connect(gain).connect(ctx.destination);
  osc.start();
  wail.start();
  siren = { ctx, gain };
}

function updateSiren() {
  if (!siren) return;
  const on = ambulance.sirenOn && soundChk.checked;
  if (on && siren.ctx.state === 'suspended') siren.ctx.resume();
  siren.gain.gain.setTargetAtTime(on ? 0.045 : 0, siren.ctx.currentTime, 0.08);
}

function toggleEmergency() {
  ensureSiren();
  ambulance.setEmergency(!ambulance.emergency);
  updateHud();
}
emergencyBtn.addEventListener('click', toggleEmergency);

// ---- manual signal control

const sigJunction = $('sigJunction');
const sigList = $('sigApproaches');
for (const n of graph.junctions) sigJunction.add(new Option(n.name, n.id));
const sigNode = () => graph.nodes.get(sigJunction.value);

function buildSignalRows() {
  sigList.innerHTML = '';
  for (const lane of sigNode().inLanes) {
    const li = document.createElement('li');
    li.innerHTML =
      '<span class="lamp"></span><span class="name"></span><span class="btns">' +
      '<button type="button" data-light="r" title="Red">R</button>' +
      '<button type="button" data-light="a" title="Yellow">Y</button>' +
      '<button type="button" data-light="g" title="Green">G</button></span>';
    li.children[1].textContent = 'from ' + lane.from.name;
    li.querySelectorAll('button').forEach((b) =>
      b.addEventListener('click', () => {
        traffic.setSignal(sigNode(), lane, b.dataset.light);
        updateSignalPanel();
      }),
    );
    li.lane = lane;
    sigList.appendChild(li);
  }
  updateSignalPanel();
}

function updateSignalPanel() {
  const node = sigNode();
  const mode = traffic.signalMode(node);
  const modeEl = $('sigMode');
  modeEl.className = 'mode ' + mode;
  modeEl.textContent = {
    auto: 'Automatic cycle — press R / Y / G to take control',
    manual: 'Manual control — lights stay as set',
    priority: 'Held green for the ambulance — control returns when it passes',
  }[mode];
  for (const li of sigList.children) {
    const light = li.lane.light;
    li.firstChild.className = 'lamp ' + light;
    li.querySelectorAll('button').forEach((b) => {
      b.classList.toggle('on', b.dataset.light === light);
      b.disabled = mode === 'priority';
    });
  }
  $('sigAuto').disabled = mode !== 'manual';
}

sigJunction.addEventListener('change', buildSignalRows);
$('sigAuto').addEventListener('click', () => {
  traffic.setAuto(sigNode());
  updateSignalPanel();
});
buildSignalRows();

function replan() {
  ambulance.setRoute(pickupSel.value, hospitalSel.value);
}
pickupSel.addEventListener('change', replan);
hospitalSel.addEventListener('change', replan);

function toggleDispatch() {
  ensureSiren();
  if (ambulance.state === 'pending' || ambulance.state === 'enroute') ambulance.reset();
  else ambulance.dispatch();
  updateHud();
}
dispatchBtn.addEventListener('click', toggleDispatch);

document.querySelectorAll('#cams button').forEach((b) => b.addEventListener('click', () => setCameraMode(b.dataset.cam)));
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLSelectElement) return;
  if (e.key === '1') setCameraMode('overview');
  else if (e.key === '2') setCameraMode('follow');
  else if (e.key === '3') setCameraMode('junction');
  else if (e.key === 'd' || e.key === 'D') toggleDispatch();
  else if (e.key === 'e' || e.key === 'E') toggleEmergency();
});

const clockText = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const distText = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

function updateHud() {
  const a = ambulance;
  const live = a.state === 'pending' || a.state === 'enroute';
  pickupSel.disabled = hospitalSel.disabled = live;
  dispatchBtn.textContent = live ? 'Recall / reset' : a.state === 'arrived' ? 'Dispatch again' : 'Dispatch ambulance';
  dispatchBtn.classList.toggle('reset', live);

  const stateEl = $('state');
  const text = {
    staged: 'Standing by at pickup',
    pending: 'Joining traffic…',
    enroute: a.blocked
      ? 'Blocked by traffic queue'
      : a.overtaking ? 'Overtaking — siren on' : a.emergency ? 'Emergency run — siren on' : 'En route (routine)',
    arrived: `Arrived in ${clockText(a.elapsed)}`,
  }[a.state];
  stateEl.textContent = text;
  stateEl.className = 'state' + (a.blocked ? ' blocked' : a.state === 'enroute' ? ' moving' : '');

  const names = [a.route[0].from.name, ...a.route.map((l) => l.to.name)];
  $('route').textContent = names.join(' → ');
  $('speed').textContent = Math.round(a.speed * 3.6);
  $('remaining').textContent = distText(a.remaining);
  $('eta').textContent = a.state === 'enroute' ? clockText(a.eta) : '–';
  $('elapsed').textContent = clockText(a.elapsed);

  const next = a.state === 'arrived' ? null : a.nextJunction();
  $('next').innerHTML = '';
  if (next) {
    const b = document.createElement('b');
    b.textContent = next.node.name;
    $('next').append('Next junction: ', b, ` · ${distText(next.dist - a.traveled)} · ${LEVELS[next.node.level]}`);
  }

  // Emergency status, cleared vehicles and the signals still ahead.
  emergencyBtn.textContent = `Emergency mode: ${a.emergency ? 'ON' : 'OFF'}`;
  emergencyBtn.classList.toggle('on', a.emergency);
  emergencyBtn.setAttribute('aria-pressed', String(a.emergency));
  const ahead = a.state === 'arrived' ? [] : a.upcomingSignals();
  $('emg').hidden = !a.emergency;
  $('cleared').textContent = traffic.cleared;
  $('overtaken').textContent = traffic.overtaken;
  $('held').textContent = ahead.filter((s) => s.priority).length;
  const sigUl = $('routeSignals');
  sigUl.innerHTML = '';
  for (const s of ahead) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="lamp"></span><span class="name"></span><span class="dist"></span>';
    li.firstChild.className = 'lamp ' + s.light;
    li.children[1].textContent = s.node.name;
    li.children[2].textContent = distText(s.dist);
    if (s.priority) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'PRIORITY';
      li.appendChild(tag);
    }
    sigUl.appendChild(li);
  }
  updateSignalPanel();

  const onRoute = new Set(a.junctions.map((j) => j.node));
  for (const [n, li] of rows) {
    li.classList.toggle('onroute', onRoute.has(n));
    li.classList.toggle('next', !!next && next.node === n);
    li.classList.toggle('inspect', rig.inspect === n);
    li.children[1].textContent = Math.round(n.queue);
    li.children[1].title = 'Vehicles queued at this junction';
    li.children[2].textContent = LEVELS[n.level];
    li.children[2].className = 'chip l' + n.level;
    const st = a.junctionState(n); // manual | corridor | ahead | null
    const btn = li.children[3];
    btn.textContent = st === 'manual' ? 'Auto' : 'Clear';
    btn.classList.toggle('on', st === 'manual');
    btn.disabled = st === null;
    btn.title = st === null ? 'Not ahead on the ambulance route' : st === 'manual' ? 'Return this junction to automatic' : 'Hold green here for the ambulance';
    const tag = li.children[4];
    tag.hidden = st !== 'manual' && st !== 'corridor';
    tag.textContent = st === 'manual' ? 'MANUAL GREEN — held for the ambulance' : 'GREEN CORRIDOR — held for the ambulance';
    tag.className = 'mg' + (st === 'corridor' ? ' corridor' : '');
  }

  // Golden-hour KPIs.
  $('kDelay').textContent = `${Math.round(a.queueDelay)} s`;
  $('kJunctions').textContent = `${a.junctionsCleared}/${a.junctions.length}`;
  $('kSaved').textContent = clockText(a.timeSaved);

  // Smart routing: say when the route goes around a congested junction.
  const detour = $('detour');
  detour.hidden = !a.smartRouting;
  detour.classList.toggle('rerouted', !!a.detour);
  if (a.detour) {
    const avoided = a.detour.avoided.map((x) => `${x.node.name} (${LEVELS[x.level]})`).join(', ');
    const via = a.detour.via.map((n) => n.name).join(', ');
    detour.textContent = `Rerouted: bypassing ${avoided || 'congestion'}${via ? ` via ${via}` : ''} (+${Math.round(a.detour.extra)} m)`;
  } else {
    detour.textContent = 'Smart routing on — the shortest route is also the clearest';
  }

  updateDriver();
}

// ------------------------------------------------------------------- loop

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Optional deep links: ?cam=1|2|3, ?go=1 (dispatch immediately), ?emergency=1
// and ?warp=SECONDS (fast-forward the simulation before the first frame).
const params = new URLSearchParams(location.search);
if (params.get('smart')) {
  smartChk.checked = true;
  ambulance.setSmartRouting(true);
}
if (params.get('emergency')) ambulance.setEmergency(true);
if (params.get('go')) ambulance.dispatch();
for (let t = Math.min(900, +params.get('warp') || 0); t > 0; t -= 0.05) {
  traffic.update(0.05);
  ambulance.update(0.05);
}
const startCam = { 2: 'follow', 3: 'junction' }[params.get('cam')];
if (startCam) {
  setCameraMode(startCam);
  rig.t = 1;
  wantedView(0);
  rig.pos.copy(rig.wantPos);
  rig.tgt.copy(rig.wantTgt);
}

let last = null;
let hudT = 0;
let time = 0;
renderer.setAnimationLoop((now) => {
  // The first frame has no previous timestamp; never step time backwards.
  const dt = last === null ? 0 : Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  time += dt;
  traffic.update(dt);
  ambulance.update(dt);
  updateSiren();
  updateCamera(dt, time);
  hudT -= dt;
  if (hudT <= 0) {
    hudT = 0.2;
    updateHud();
  }
  renderer.render(scene, camera);
});
updateHud();
