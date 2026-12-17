// Procedural 3D ambulance: flashing lightbar (real PointLights), glowing route
// line, and dispatch along the road graph inside the live traffic stream.
import * as THREE from 'three';
import { lanePose, ROAD_Y } from './graph.js';
import { makeVehicle } from './traffic.js';

export const PICKUPS = [
  { id: 'BAI', label: 'Bairagarh · VIP Road (Kamla Park)' },
  { id: 'OLD', label: 'Old Bhopal · Chowk Bazaar' },
  { id: 'KOL', label: 'Kolar Road' },
];
export const HOSPITALS = [
  { id: 'AII', label: 'AIIMS Bhopal' },
  { id: 'HAM', label: 'Hamidia Hospital' },
  { id: 'BAN', label: 'Bansal Hospital' },
  { id: 'JPH', label: 'JP Hospital' },
];

const SPEC = { len: 6.2, w: 2.2, v0: 21, a: 2.6, b: 3.6, T: 0.9, s0: 1.5 };
const KERB = 6.5; // lateral offset of the parked position (off the carriageway)
const PASS_LAT = -1.9; // overtaking line: right-hand edge of its own carriageway
const PREEMPT_RANGE = 280; // metres ahead at which signals are switched for the ambulance
const CRUISE = 15; // m/s, routine driving
const EMERGENCY_SPEED = 22; // m/s, clear road with siren on
const PASSING_SPEED = 12.5; // m/s, while squeezing past pulled-over traffic
// Planning figures used for ETA and the "time saved" estimate.
const ROUTINE_AVG = 13.5; // m/s averaged over a routine drive
const EMERGENCY_AVG = 19; // m/s averaged over an emergency drive
const JUNCTION_DELAY = [22, 48, 80]; // typical wait (s) at an un-cleared Low / Medium / Jammed junction
const CLEARED_DELAY = 3; // slowing through a junction that is held green
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

const sameRoute = (a, b) => a.length === b.length && a.every((lane, i) => lane === b[i]);

function buildMesh() {
  const g = new THREE.Group();
  const mat = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.15, ...extra });
  const white = mat(0xf6f7f8);
  const red = mat(0xd9211c);
  const glass = mat(0x15202e, { roughness: 0.15, metalness: 0.6 });
  const dark = mat(0x16171b, { roughness: 0.8 });
  const amber = mat(0xffa51e, { emissive: 0xff8a00, emissiveIntensity: 0.6 });
  const head = mat(0xfff6cf, { emissive: 0xfff0b0, emissiveIntensity: 2 });
  const tail = mat(0xb01010, { emissive: 0xff1a1a, emissiveIntensity: 1.2 });
  const add = (geo, m, x, y, z) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    g.add(mesh);
    return mesh;
  };
  const bx = (w, h, l) => new THREE.BoxGeometry(w, h, l);

  add(bx(2.2, 0.5, 6.2), white, 0, 0.7, 0); // chassis
  add(bx(2.3, 1.9, 3.9), white, 0, 1.9, -1.1); // patient module
  add(bx(2.2, 1.25, 1.6), white, 0, 1.55, 1.65); // cab
  add(bx(2.1, 0.55, 0.75), white, 0, 1.2, 2.72); // bonnet
  add(bx(2.0, 0.7, 0.06), glass, 0, 1.78, 2.46); // windscreen
  for (const x of [-1.11, 1.11]) {
    add(bx(0.04, 0.6, 1.1), glass, x, 1.8, 1.7); // cab side windows
    add(bx(0.04, 0.5, 1.2), glass, x, 2.3, -0.3); // module windows
    add(bx(0.03, 0.28, 3.92), red, x * 1.045, 1.3, -1.1); // red band
    add(bx(0.03, 0.12, 3.92), amber, x * 1.045, 1.05, -1.1); // reflective band
    add(bx(0.03, 0.9, 0.3), red, x * 1.045, 2.1, -1.9); // red cross
    add(bx(0.03, 0.3, 0.9), red, x * 1.045, 2.1, -1.9);
  }
  add(bx(0.9, 0.03, 0.3), red, 0, 2.86, -1.4); // roof cross (seen from command view)
  add(bx(0.3, 0.03, 0.9), red, 0, 2.86, -1.4);
  add(bx(0.9, 0.9, 0.03), red, 0, 2.0, -3.06); // rear door cross
  add(bx(0.5, 0.2, 0.05), head, -0.7, 1.05, 3.1);
  add(bx(0.5, 0.2, 0.05), head, 0.7, 1.05, 3.1);
  add(bx(0.4, 0.2, 0.05), tail, -0.8, 1.0, -3.1);
  add(bx(0.4, 0.2, 0.05), tail, 0.8, 1.0, -3.1);
  add(bx(2.3, 0.25, 0.3), dark, 0, 0.55, 3.05); // bumpers
  add(bx(2.3, 0.25, 0.3), dark, 0, 0.55, -3.05);
  const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.3, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  for (const x of [-1.02, 1.02]) for (const z of [-1.9, 1.9]) add(wheelGeo, dark, x, 0.42, z);

  // Lightbar: emissive lenses + real lights that splash onto road and buildings.
  add(bx(1.9, 0.1, 0.5), dark, 0, 2.9, 0.55);
  const lensGeo = bx(0.8, 0.22, 0.42);
  const lenses = [0xff1a1a, 0x1e56ff].map((color, i) => {
    const m = mat(0x111111, { emissive: color, emissiveIntensity: 0 });
    add(lensGeo, m, i ? 0.5 : -0.5, 3.04, 0.55).castShadow = false;
    add(bx(0.4, 0.16, 0.2), m, i ? 0.8 : -0.8, 2.92, -2.95).castShadow = false; // rear beacons
    return m;
  });
  const lights = [0xff2a2a, 0x2a5cff].map((color, i) => {
    const light = new THREE.PointLight(color, 0, 85, 1.7);
    light.position.set(i ? 0.6 : -0.6, 3.5, 0.55);
    g.add(light);
    return light;
  });
  const beam = new THREE.SpotLight(0xfff1c8, 500, 75, 0.5, 0.7, 1.6);
  beam.position.set(0, 1.3, 3.1);
  beam.target.position.set(0, 0, 26);
  g.add(beam, beam.target);

  return { group: g, lenses, lights };
}

function buildRibbonMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uHead: { value: 0 }, uTime: { value: 0 }, uColor: { value: new THREE.Color(0x2affc0) } },
    vertexShader: /* glsl */ `
      attribute float aDist;
      attribute float aSide;
      varying float vDist;
      varying float vSide;
      void main() {
        vDist = aDist;
        vSide = aSide;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uHead;
      uniform float uTime;
      uniform vec3 uColor;
      varying float vDist;
      varying float vSide;
      void main() {
        float ahead = vDist - uHead;
        if (ahead < 3.0) discard;
        float edge = smoothstep(0.0, 0.55, 1.0 - abs(vSide));
        float flow = 0.55 + 0.45 * sin(vDist * 0.35 - uTime * 7.0);
        float near = 0.3 + 0.7 * exp(-ahead / 150.0);
        float a = edge * flow * near * smoothstep(3.0, 14.0, ahead);
        gl_FragColor = vec4(uColor * (0.7 + 0.7 * flow), a);
      }`,
  });
}

export class Ambulance {
  constructor(scene, graph, traffic) {
    this.scene = scene;
    this.graph = graph;
    this.traffic = traffic;
    this.state = 'staged'; // staged | pending | enroute | arrived
    this.position = new THREE.Vector3();
    this.forward = new THREE.Vector3(0, 0, 1);
    this.clock = 0;
    this.elapsed = 0;
    this.avgSpeed = 12;
    this.total = 0;
    this.junctions = [];
    this.emergency = false;
    this.smartRouting = false;
    this.detour = null; // { avoided: [{node, level}], via: [node], extra } when routed around congestion
    this.queueDelay = 0; // seconds spent crawling (< 2.5 m/s) behind traffic or signals
    this.junctionsCleared = 0; // junctions crossed on a held green without stopping
    this.baseline = 0; // estimated trip time with no clearance at all
    this._planT = 0;

    const { group, lenses, lights } = buildMesh();
    this.mesh = group;
    this.lenses = lenses;
    this.lights = lights;
    scene.add(group);

    this.veh = makeVehicle('ambulance', SPEC);
    this.veh.isAmbulance = true;
    this.veh.onArrive = () => { this.state = 'arrived'; };
    traffic.amb = this.veh;

    this.ribbon = new THREE.Mesh(new THREE.BufferGeometry(), buildRibbonMaterial());
    this.ribbon.frustumCulled = false;
    this.ribbon.renderOrder = 2;
    scene.add(this.ribbon);

    this.setRoute(PICKUPS[0].id, HOSPITALS[0].id);
  }

  /** Plan a new trip and park the ambulance at the pickup. Ignored while driving. */
  setRoute(pickupId, hospitalId) {
    if (this.state === 'pending' || this.state === 'enroute') return;
    this.pickupId = pickupId;
    this.hospitalId = hospitalId;
    const { route, detour } = this._plan();
    this.detour = detour;
    this._releaseSignals();
    this.route = route;
    this.junctions = [];
    this.veh.routeAt = new Map();
    let base = 0;
    const pts = [];
    const pos = new THREE.Vector3();
    const dir = new THREE.Vector3();
    route.forEach((lane, i) => {
      const conn = route[i + 1] ? lane.conns.get(route[i + 1]) : null;
      const total = lane.L + (conn ? conn.len : 0);
      this.veh.routeAt.set(lane, { i, base });
      if (conn && lane.to.kind === 'junction') {
        const nx = route[i + 1];
        const side = nx.dir.x * lane.dir.z - nx.dir.z * lane.dir.x; // + = to the left
        this.junctions.push({
          node: lane.to, dist: base + lane.L, lane, connLen: conn.len,
          turn: side > 0.35 ? 'left' : side < -0.35 ? 'right' : 'straight',
          nextRoad: nx.edge.name,
          held: false, manualClear: false, passed: false, wasHeld: false, delay: 0, baseDelay: 0,
        });
      }
      for (let s = 0; s < total; s += 2.5) {
        lanePose(lane, conn, s, pos, dir);
        pts.push({ x: pos.x, z: pos.z, dx: dir.x, dz: dir.z, d: base + s });
      }
      base += total;
    });
    this.total = base;
    this._buildRibbon(pts);
    this._stage();
  }

  /** Shortest route, or (smart routing) the route that best avoids congested junctions. */
  _plan() {
    const direct = this.graph.routeLanes(this.pickupId, this.hospitalId);
    if (!this.smartRouting) return { route: direct, detour: null };
    const smart = this.graph.routeLanes(this.pickupId, this.hospitalId, (n) => this.traffic.junctionCost(n));
    if (sameRoute(smart, direct)) return { route: direct, detour: null };
    const length = (r) => r.reduce((sum, l) => sum + l.edge.length, 0);
    const onSmart = new Set(smart.map((l) => l.to));
    const onDirect = new Set(direct.map((l) => l.to));
    return {
      route: smart,
      detour: {
        avoided: direct.map((l) => l.to).filter((n) => n.isJunction && !onSmart.has(n)).map((node) => ({ node, level: node.level })),
        via: smart.map((l) => l.to).filter((n) => n.isJunction && !onDirect.has(n)),
        extra: length(smart) - length(direct),
      },
    };
  }

  /** Turn congestion-aware routing on or off; re-plans straight away if not yet driving. */
  setSmartRouting(on) {
    this.smartRouting = !!on;
    this._replan();
  }

  /** Re-plan while parked if congestion has changed which route is best. */
  _replan() {
    if (this.state !== 'staged') return;
    const { route } = this._plan();
    if (!sameRoute(route, this.route)) this.setRoute(this.pickupId, this.hospitalId);
  }

  dispatch() {
    if (this.state === 'arrived') this._stage();
    if (this.state !== 'staged') return;
    this._replan();
    // What this trip would take with no signal clearance, at today's congestion.
    this.baseline = this.total / ROUTINE_AVG;
    for (const j of this.junctions) {
      j.baseDelay = JUNCTION_DELAY[j.node.level];
      this.baseline += j.baseDelay;
    }
    this.state = 'pending';
    this.elapsed = 0;
    this.avgSpeed = 12;
    this.traffic.tripId++;
    this.traffic.cleared = 0;
    this.traffic.overtaken = 0;
  }

  /** Siren + lightbar on: signals ahead turn green, traffic pulls over, overtaking allowed. */
  setEmergency(on) {
    this.emergency = this.veh.emergency = !!on;
    if (!on) this._releaseSignals();
  }

  /** Operator clears one junction: hold green for the ambulance's approach until it is through. */
  clearJunction(node) {
    const j = this.junctions.find((x) => x.node === node && !x.passed);
    if (!j || this.state === 'arrived') return false;
    j.manualClear = true;
    this._prioritiseSignals();
    return true;
  }

  /** Hand a manually cleared junction back (the green corridor may still hold it). */
  autoJunction(node) {
    const j = this.junctions.find((x) => x.node === node);
    if (j) j.manualClear = false;
    this._prioritiseSignals();
  }

  /** 'manual' (operator cleared), 'corridor' (emergency priority), 'ahead' or null (not on route / passed). */
  junctionState(node) {
    const j = this.junctions.find((x) => x.node === node);
    if (!j || j.passed || this.state === 'arrived') return null;
    return j.manualClear ? 'manual' : j.held ? 'corridor' : 'ahead';
  }

  /**
   * Hold green on the approach to each junction that is manually cleared or (in
   * emergency mode) coming up within range; hand it back once the ambulance is through.
   */
  _prioritiseSignals() {
    const enroute = this.state === 'enroute';
    const t = this.traveled;
    for (const j of this.junctions) {
      const d = j.dist - t; // distance to the stop line
      if (!j.passed && (this.state === 'arrived' || (enroute && d < -j.connLen))) {
        j.passed = true;
        j.manualClear = false;
        if (j.wasHeld && j.delay < 2) this.junctionsCleared++;
      }
      const want = !j.passed && (j.manualClear || (enroute && this.emergency && d < PREEMPT_RANGE));
      if (want && !j.held) {
        this.traffic.preempt(j.node, j.lane);
        j.held = true;
      } else if (!want && j.held) {
        this.traffic.release(j.node);
        j.held = false;
      }
      if (j.held && enroute && d < 30) j.wasHeld = true;
    }
  }

  _releaseSignals() {
    for (const j of this.junctions) {
      if (j.held) this.traffic.release(j.node);
      j.held = false;
    }
  }

  /** Signals still ahead on the route, nearest first, for the HUD. */
  upcomingSignals() {
    const t = this.traveled;
    return this.junctions
      .filter((j) => j.dist > t)
      .map((j) => ({ node: j.node, light: j.lane.light, dist: j.dist - t, priority: j.held, manual: j.manualClear }));
  }

  /** Turn-by-turn guidance for the driver's cab display. */
  instruction() {
    const hospital = this.route[this.route.length - 1].to.name;
    if (this.state === 'arrived') return { primary: `Arrived at ${hospital}`, secondary: 'Hand over to the trauma team' };
    if (this.state !== 'enroute') {
      return { primary: `Stand by at ${this.route[0].from.name}`, secondary: `Head out on ${this.route[0].edge.name}` };
    }
    const road = this.veh.lane.edge.name;
    const j = this.nextJunction();
    if (!j) return { primary: `Continue on ${road} → ${hospital} in ${Math.round(this.remaining)} m`, secondary: 'Destination on the left' };
    const then = j.turn === 'straight' ? `straight on to ${j.nextRoad}` : `turn ${j.turn} onto ${j.nextRoad}`;
    return {
      primary: `Continue on ${road} → ${j.node.name} in ${Math.round(Math.max(0, j.dist - this.traveled))} m`,
      secondary: `Then ${then}`,
    };
  }

  /** Corridor status shown to the driver: { key, label }. */
  corridorStatus() {
    if (this.state === 'staged') return { key: 'idle', label: 'STANDING BY' };
    if (this.state === 'pending') return { key: 'caution', label: 'JOINING TRAFFIC' };
    if (this.state === 'arrived') return { key: 'clear', label: 'ARRIVED — HANDOVER' };
    const j = this.nextJunction();
    if (j && j.manualClear) return { key: 'granted', label: 'CLEARANCE GRANTED' };
    const crawling = this.veh.v < 2.5 && this.traveled > 20 && this.remaining > 25;
    if (crawling || this.traffic.queueAhead(this.veh, 45)) return { key: 'queue', label: 'QUEUE AHEAD — HOLD LEFT' };
    if (j && j.dist - this.traveled < 130 && j.lane.light !== 'g') return { key: 'caution', label: 'CAUTION — APPROACHING SIGNAL' };
    return { key: 'clear', label: 'CORRIDOR CLEARED — PROCEED' };
  }

  reset() {
    this.traffic.remove(this.veh);
    this._stage();
  }

  _stage() {
    const v = this.veh;
    v.route = this.route;
    v.routeIdx = 0;
    v.routeBase = 0;
    v.lat = v.parkLat = KERB;
    v.v0 = CRUISE;
    v.v = 0;
    v.s = v.len / 2 + 1;
    this._releaseSignals();
    for (const j of this.junctions) {
      j.manualClear = j.passed = j.wasHeld = false;
      j.delay = 0;
    }
    this.queueDelay = 0;
    this.junctionsCleared = 0;
    this.state = 'staged';
    this.elapsed = 0;
    this.ribbon.visible = true;
    lanePose(this.route[0], null, v.s, v.pos, v.dir);
    this.forward.copy(v.dir);
    this._place();
  }

  _buildRibbon(pts) {
    const n = pts.length;
    const position = new Float32Array(n * 6);
    const aDist = new Float32Array(n * 2);
    const aSide = new Float32Array(n * 2);
    const index = [];
    const halfW = 1.25;
    pts.forEach((p, i) => {
      // left of travel = (dz, -dx)
      position.set([p.x + p.dz * halfW, ROAD_Y + 0.3, p.z - p.dx * halfW], i * 6);
      position.set([p.x - p.dz * halfW, ROAD_Y + 0.3, p.z + p.dx * halfW], i * 6 + 3);
      aDist[i * 2] = aDist[i * 2 + 1] = p.d;
      aSide[i * 2] = -1;
      aSide[i * 2 + 1] = 1;
      if (i < n - 1) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geo.setAttribute('aDist', new THREE.BufferAttribute(aDist, 1));
    geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
    geo.setIndex(index);
    this.ribbon.geometry.dispose();
    this.ribbon.geometry = geo;
  }

  get traveled() {
    if (this.state === 'arrived') return this.total;
    return this.state === 'enroute' ? this.veh.routeBase + this.veh.s : 0;
  }
  get remaining() { return Math.max(0, this.total - this.traveled); }
  get speed() { return this.state === 'enroute' ? this.veh.v : 0; }
  /** Seconds to the hospital: remaining distance plus expected waits at the junctions ahead. */
  get eta() {
    if (this.state === 'arrived') return 0;
    const t = this.traveled;
    let s = this.remaining / (this.emergency ? EMERGENCY_AVG : ROUTINE_AVG);
    for (const j of this.junctions) {
      if (j.dist > t) s += j.held || this.emergency ? CLEARED_DELAY : JUNCTION_DELAY[j.node.level];
    }
    return s;
  }
  /** Estimated seconds saved against the un-cleared baseline fixed at dispatch. */
  get timeSaved() {
    if (this.state === 'arrived') return Math.max(0, this.baseline - this.elapsed);
    if (this.state !== 'enroute') return 0;
    const t = this.traveled;
    let projected = this.elapsed + this.remaining / (this.emergency ? EMERGENCY_AVG : ROUTINE_AVG);
    for (const j of this.junctions) {
      if (j.dist > t) projected += j.held || this.emergency ? CLEARED_DELAY : j.baseDelay;
    }
    return Math.max(0, this.baseline - projected);
  }
  /** Close enough that the hospital should be getting ready. */
  get preArrival() {
    return this.state === 'enroute' && (this.veh.routeIdx === this.route.length - 1 || this.remaining < 110);
  }
  get blocked() { return this.state === 'enroute' && this.veh.v < 2 && this.traveled > 20 && this.remaining > 25; }
  get sirenOn() { return this.emergency && this.state === 'enroute'; }
  get overtaking() { return this.sirenOn && this.veh.lat < -0.6; }

  /** Next junction on the route still ahead of the ambulance. */
  nextJunction() {
    const t = this.traveled;
    return this.junctions.find((j) => j.dist > t) || null;
  }

  /** Junction the preview camera should watch: the worst one still ahead. */
  focusJunction() {
    const t = this.traveled;
    const ahead = this.junctions.filter((j) => j.dist > t);
    return ahead.find((j) => j.node.level === 2) || ahead.find((j) => j.node.level === 1) || ahead[0] || null;
  }

  update(dt) {
    this.clock += dt;
    const v = this.veh;

    if (this.state === 'pending' && this.traffic.enter(v, this.route[0], v.len / 2 + 1)) {
      this.state = 'enroute';
    }

    // While parked, keep the planned route in step with live congestion.
    if (this.state === 'staged' && this.smartRouting && (this._planT -= dt) <= 0) {
      this._planT = 2;
      this._replan();
    }

    if (this.state === 'enroute' && v.lane) {
      this.elapsed += dt;
      if (v.v < 2.5 && this.traveled > 20 && this.remaining > 25) {
        this.queueDelay += dt;
        const nj = this.nextJunction();
        if (nj) nj.delay += dt;
      }
      this.avgSpeed += (v.v - this.avgSpeed) * Math.min(1, dt / 5);
      // Pull out from the kerb at the start, pull over at the hospital.
      const last = v.routeIdx === this.route.length - 1;
      const pullOut = v.routeIdx === 0 ? 1 - smooth((v.s - v.len / 2 - 1) / 22) : 0;
      const pullIn = last ? smooth(1 - (v.lane.L - v.len / 2 - 3 - v.s) / 24) : 0;
      // Overtake: when traffic ahead has pulled over, move out to the right-hand
      // edge of our own carriageway, then return to the lane centre once past.
      const passing = this.emergency && this.traffic.passNeeded;
      let goal = passing ? PASS_LAT : 0;
      let rate = 2.6;
      if (pullOut > 0 || pullIn > 0) {
        goal = KERB * Math.max(pullOut, pullIn);
        rate = 8;
      }
      // Only move sideways if nobody is alongside in that space.
      const lat = v.lat + Math.max(-rate * dt, Math.min(rate * dt, goal - v.lat));
      if (this.traffic.lateralFree(v, lat)) v.lat = lat;
      v.v0 = this.emergency ? (passing ? PASSING_SPEED : EMERGENCY_SPEED) : CRUISE;
      lanePose(v.lane, v.conn, v.s, v.pos, v.dir);
    }
    this._prioritiseSignals();

    this._place();
    this.forward.lerp(v.dir, 1 - Math.exp(-dt * 5)).normalize();

    // Double-flash strobe, red then blue.
    const live = this.emergency && (this.state === 'pending' || this.state === 'enroute');
    const ph = (this.clock * 1.8) % 1;
    const pulse = ((ph * 2) % 1) * 3 % 1 < 0.55 ? 1 : 0;
    const on = [live && ph < 0.5 ? pulse : 0, live && ph >= 0.5 ? pulse : 0];
    for (let i = 0; i < 2; i++) {
      this.lights[i].intensity = on[i] * 650;
      this.lenses[i].emissiveIntensity = on[i] * 4 + (live ? 0.25 : 0.05);
    }
    this.ribbon.material.uniforms.uColor.value.setHex(this.emergency ? 0xff5a3c : 0x2affc0);

    const u = this.ribbon.material.uniforms;
    u.uTime.value = this.clock;
    u.uHead.value = this.state === 'enroute' ? this.traveled : -10;
    this.ribbon.visible = this.state !== 'arrived';
  }

  _place() {
    const v = this.veh;
    this.position.set(v.pos.x + v.dir.z * v.lat, ROAD_Y, v.pos.z - v.dir.x * v.lat);
    this.mesh.position.copy(this.position);
    this.mesh.rotation.y = Math.atan2(v.dir.x, v.dir.z);
  }
}
