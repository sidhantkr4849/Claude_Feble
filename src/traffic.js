// Indian left-hand traffic: procedural vehicles, signal cycles, queueing and
// live per-junction congestion.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { lanePose, ROAD_Y, LANE_OFFSET, JUNCTION_R } from './graph.js';

export const LEVELS = ['Low', 'Medium', 'Jammed'];

const GREEN = 11;
const AMBER = 3;
const ALL_RED = 2;
const PHASE = GREEN + AMBER + ALL_RED;
const PRE_AMBER = 2.5; // amber shown to other approaches when an ambulance pre-empts
const YIELD_RANGE = 90; // vehicles this far ahead of an emergency ambulance pull over
const PASS_RANGE = 55; // ...and inside this range the ambulance moves out to pass
const KERB_EDGE = 3.3; // outer edge of a pulled-over vehicle, from the lane centre
// Routing penalty (equivalent metres of driving) for a Low / Medium / Jammed junction.
const ROUTE_PENALTY = [0, 180, 450];

// Queued vehicles (smoothed) at which a junction becomes Medium / Jammed.
const MEDIUM_AT = 6;
const JAMMED_AT = 13;

// len/w in metres, v0 = cruise speed (m/s), a/b = accel/comfortable braking,
// T = time headway, s0 = standstill gap, lat = lateral wander inside the lane.
export const TYPES = {
  car: { len: 4.2, w: 1.8, v0: 13.5, a: 2.0, b: 3.0, T: 1.1, s0: 1.8, share: 0.42, lat: [-0.3, 0.4] },
  auto: { len: 2.9, w: 1.4, v0: 10.5, a: 1.7, b: 3.0, T: 1.0, s0: 1.4, share: 0.2, lat: [-0.2, 0.9] },
  bike: { len: 1.9, w: 0.7, v0: 14.5, a: 2.8, b: 3.5, T: 0.8, s0: 1.0, share: 0.28, lat: [-0.6, 1.5] },
  bus: { len: 10.5, w: 2.5, v0: 10, a: 1.2, b: 2.5, T: 1.4, s0: 2.2, share: 0.1, lat: [-0.1, 0.2] },
};

const TINTS = {
  car: [0xffffff, 0xe9ebee, 0xc6cace, 0xb0b5ba, 0xf4f1e8, 0xd8dbe0],
  auto: [0xffffff],
  bike: [0xd02a2a, 0x2a2c31, 0x2458c0, 0xe2e2e2, 0x1f7a45, 0xe08a1c],
  bus: [0xffffff],
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeVehicle(type, spec) {
  return {
    type,
    len: spec.len, w: spec.w, v0: spec.v0, a: spec.a, b: spec.b, T: spec.T, s0: spec.s0,
    lat: 0, home: 0, s: 0, v: 0,
    yielding: false, yieldTrip: -1, emergency: false, parkLat: -Infinity, routeAt: null,
    lane: null, next: null, conn: null,
    inBox: false, active: false, stamp: -1, wait: 0,
    route: null, routeIdx: 0, routeBase: 0,
    isAmbulance: false, onArrive: null,
    slot: -1,
    pos: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, 1),
  };
}

// ---------------------------------------------------------------- geometry

function paint(geo, hex, x = 0, y = 0, z = 0) {
  geo.translate(x, y, z);
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
const box = (w, h, l, hex, x, y, z) => paint(new THREE.BoxGeometry(w, h, l), hex, x, y, z);
function wheel(r, w, x, z) {
  const g = new THREE.CylinderGeometry(r, r, w, 10);
  g.rotateZ(Math.PI / 2);
  return paint(g, 0x14151a, x, r, z);
}

const GLASS = 0x1c2a3a;
const HEAD = 0xfff2b0;
const TAIL = 0xc01818;

// All models face +Z and sit on y = 0. Body paint is white so the per-instance
// tint decides the colour.
function buildGeometry(type) {
  const p = [];
  if (type === 'car') {
    p.push(box(1.8, 0.62, 4.2, 0xffffff, 0, 0.62, 0));
    p.push(box(1.62, 0.52, 2.3, GLASS, 0, 1.18, -0.2));
    p.push(box(1.64, 0.07, 2.0, 0xffffff, 0, 1.46, -0.2));
    p.push(box(1.5, 0.14, 0.06, HEAD, 0, 0.72, 2.1), box(1.5, 0.14, 0.06, TAIL, 0, 0.72, -2.1));
    for (const x of [-0.86, 0.86]) for (const z of [-1.35, 1.35]) p.push(wheel(0.33, 0.24, x, z));
  } else if (type === 'auto') {
    p.push(box(1.36, 0.85, 2.1, 0x2c8f3c, 0, 0.78, -0.3)); // green body
    p.push(box(0.9, 0.7, 0.7, 0x2c8f3c, 0, 0.7, 1.0)); // nose
    p.push(box(1.4, 0.5, 2.5, 0xf4c81c, 0, 1.55, -0.15)); // yellow canopy
    p.push(box(1.1, 0.5, 0.05, GLASS, 0, 1.25, 1.02));
    p.push(box(0.3, 0.14, 0.06, HEAD, 0, 0.95, 1.37), box(1.1, 0.12, 0.06, TAIL, 0, 0.6, -1.37));
    p.push(wheel(0.26, 0.18, 0, 1.05), wheel(0.26, 0.18, -0.62, -0.95), wheel(0.26, 0.18, 0.62, -0.95));
  } else if (type === 'bike') {
    p.push(box(0.26, 0.42, 1.35, 0xffffff, 0, 0.62, 0));
    p.push(box(0.5, 0.06, 0.08, 0x2a2a2a, 0, 1.02, 0.5)); // handlebar
    p.push(box(0.44, 0.62, 0.3, 0x39506e, 0, 1.2, -0.1)); // rider
    p.push(box(0.26, 0.26, 0.28, 0x16181c, 0, 1.66, -0.06)); // helmet
    p.push(box(0.12, 0.1, 0.05, HEAD, 0, 0.85, 0.7), box(0.12, 0.08, 0.05, TAIL, 0, 0.75, -0.7));
    p.push(wheel(0.3, 0.12, 0, 0.62), wheel(0.3, 0.12, 0, -0.62));
  } else {
    // Red BCLL city bus
    p.push(box(2.5, 2.5, 10.5, 0xc4201c, 0, 1.75, 0));
    p.push(box(2.54, 0.85, 9.3, GLASS, 0, 2.3, -0.2));
    p.push(box(2.53, 0.2, 10.52, 0xf2f2f2, 0, 1.55, 0));
    p.push(box(2.2, 1.1, 0.06, GLASS, 0, 2.2, 5.24));
    p.push(box(2.0, 0.35, 0.06, 0xf4c81c, 0, 2.85, 5.25)); // destination board
    p.push(box(2.1, 0.16, 0.06, HEAD, 0, 0.85, 5.25), box(2.1, 0.16, 0.06, TAIL, 0, 0.85, -5.25));
    for (const x of [-1.15, 1.15]) for (const z of [-3.3, 3.4]) p.push(wheel(0.5, 0.32, x, z));
  }
  return mergeGeometries(p);
}

// ------------------------------------------------------------------ system

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const LAMP_ON = [0xff2a1a, 0xffb000, 0x19ff5a];
const LAMP_OFF = [0x3a0d0a, 0x3a2a05, 0x063a16];
const LIGHT_IDX = { r: 0, a: 1, g: 2 };

export class Traffic {
  constructor(graph, scene, { count = 110, seed = 11 } = {}) {
    this.graph = graph;
    this.scene = scene;
    this.rnd = mulberry32(seed);
    this.time = 0;
    this.tick = 0;
    this.vehicles = [];
    this.pending = [];
    this.spawnLanes = graph.lanes.filter((l) => !l.from.isJunction);
    this._nextSpawn = 0;
    this._congT = 0;
    this._acc = 0;
    this._room = 0;
    this._vmax = 0;
    this.amb = null; // the ambulance's vehicle state, registered by Ambulance
    this.tripId = 0;
    this.cleared = 0; // vehicles that pulled over for the ambulance this trip
    this.overtaken = 0; // vehicles the ambulance has passed this trip
    this.passNeeded = false;

    for (const n of graph.junctions) {
      n.sigIdx = Math.floor(this.rnd() * n.inLanes.length);
      n.sigT = this.rnd() * PHASE;
      n.ringFade = 0;
      n.preempt = null; // { lane, t, greenAt, clearing } while an ambulance has priority
      n.manual = null; // Map(lane -> light) while the operator controls the junction
    }
    this._updateSignals(0);

    this._createVehicles(count);
    this._buildVehicleMeshes();
    this._buildSignals();
    this._buildRings();
    this._seed();
    this._syncMeshes();
  }

  // ------------------------------------------------------------- set-up

  _createVehicles(count) {
    const names = Object.keys(TYPES);
    this.byType = Object.fromEntries(names.map((n) => [n, []]));
    for (let i = 0; i < count; i++) {
      let r = this.rnd();
      let type = names[names.length - 1];
      for (const n of names) {
        if (r < TYPES[n].share) { type = n; break; }
        r -= TYPES[n].share;
      }
      const spec = TYPES[type];
      const veh = makeVehicle(type, spec);
      veh.v0 = spec.v0 * (0.88 + this.rnd() * 0.24);
      veh.lat = veh.home = spec.lat[0] + this.rnd() * (spec.lat[1] - spec.lat[0]);
      veh.slot = this.byType[type].length;
      veh.tint = TINTS[type][Math.floor(this.rnd() * TINTS[type].length)];
      this.byType[type].push(veh);
      this.vehicles.push(veh);
    }
  }

  _buildVehicleMeshes() {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.25 });
    this.meshes = {};
    for (const [type, list] of Object.entries(this.byType)) {
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(buildGeometry(type), mat, list.length);
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      for (const veh of list) mesh.setColorAt(veh.slot, _c.set(veh.tint));
      this.meshes[type] = mesh;
      this.scene.add(mesh);
    }
  }

  _buildSignals() {
    const approaches = this.graph.junctions.flatMap((n) => n.inLanes);
    const poles = [];
    const dark = 0x23262c;
    this.lamps = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.3, 12, 8),
      new THREE.MeshBasicMaterial({ toneMapped: false }),
      approaches.length * 3,
    );
    this.bars = new THREE.InstancedMesh(
      new THREE.BoxGeometry(LANE_OFFSET * 2 - 0.9, 0.06, 0.7),
      new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.9 }),
      approaches.length,
    );
    approaches.forEach((lane, k) => {
      lane.sigSlot = k;
      lane.lightShown = '';
      // Primary signal stands on the left kerb at the stop line.
      const base = lane.p1.clone().addScaledVector(lane.left, LANE_OFFSET + 1.3);
      const yaw = Math.atan2(lane.dir.x, lane.dir.z);
      const pole = box(0.22, 6.4, 0.22, dark, 0, 3.2, 0);
      const head = box(0.75, 2.1, 0.5, dark, 0, 5.5, 0);
      const arm = box(0.12, 0.12, 2.6, 0x8a8f98, 0, 0.5, 0); // kerb bollard rail
      for (const g of [pole, head, arm]) {
        g.rotateY(yaw);
        g.translate(base.x, ROAD_Y, base.z);
        poles.push(g);
      }
      for (let i = 0; i < 3; i++) {
        _m.makeTranslation(base.x - lane.dir.x * 0.3, ROAD_Y + 6.15 - i * 0.65, base.z - lane.dir.z * 0.3);
        this.lamps.setMatrixAt(k * 3 + i, _m);
        this.lamps.setColorAt(k * 3 + i, _c.set(LAMP_OFF[i]));
      }
      _m.makeRotationY(yaw).setPosition(lane.p1.x + lane.dir.x, ROAD_Y + 0.12, lane.p1.z + lane.dir.z);
      this.bars.setMatrixAt(k, _m);
      this.bars.setColorAt(k, _c.set(LAMP_ON[0]));
    });
    const poleMesh = new THREE.Mesh(
      mergeGeometries(poles),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
    );
    poleMesh.castShadow = true;
    this.lamps.frustumCulled = this.bars.frustumCulled = false;
    this.scene.add(poleMesh, this.lamps, this.bars);
    this._showSignals();
  }

  _buildRings() {
    const geo = new THREE.RingGeometry(JUNCTION_R + 4, JUNCTION_R + 6.5, 72);
    geo.rotateX(-Math.PI / 2);
    const prioGeo = new THREE.RingGeometry(JUNCTION_R + 1.6, JUNCTION_R + 3, 72);
    prioGeo.rotateX(-Math.PI / 2);
    for (const n of this.graph.junctions) {
      n.rings = [0, 1].map(() => {
        const ring = new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({
            color: 0xffb020, transparent: true, opacity: 0, depthWrite: false,
            blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide,
          }),
        );
        ring.position.set(n.pos.x, ROAD_Y + 0.25, n.pos.z);
        ring.visible = false;
        this.scene.add(ring);
        return ring;
      });
      // Steady green ring while the junction is held for the ambulance.
      n.prioRing = new THREE.Mesh(
        prioGeo,
        new THREE.MeshBasicMaterial({
          color: 0x2affa0, transparent: true, opacity: 0.6, depthWrite: false,
          blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide,
        }),
      );
      n.prioRing.position.set(n.pos.x, ROAD_Y + 0.28, n.pos.z);
      n.prioRing.visible = false;
      this.scene.add(n.prioRing);
    }
  }

  _seed() {
    const pool = [...this.vehicles];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(this.rnd() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    for (const lane of this.graph.lanes) {
      let s = lane.L - 6 - this.rnd() * 25;
      while (pool.length) {
        const veh = pool[pool.length - 1];
        s -= veh.len / 2;
        if (s < veh.len / 2 + 6) break;
        pool.pop();
        veh.lane = lane;
        veh.s = s;
        veh.v = veh.v0 * 0.5;
        veh.active = true;
        lane.vehicles.push(veh);
        this._pickNext(veh);
        s -= veh.len / 2 + 14 + this.rnd() * 42;
      }
    }
    this.pending = pool;
  }

  // ------------------------------------------------------------ public

  /** Put a vehicle on a lane at distance s if the lane entrance is clear. */
  enter(veh, lane, s, v = 0) {
    const tail = lane.vehicles[lane.vehicles.length - 1];
    if (tail && tail.s - tail.len / 2 < s + veh.len / 2 + 4) return false;
    veh.lane = lane;
    veh.s = s;
    veh.v = v;
    veh.inBox = false;
    veh.wait = 0;
    veh.active = true;
    lane.vehicles.push(veh);
    this._pickNext(veh);
    return true;
  }

  remove(veh) {
    if (!veh.lane) return;
    const arr = veh.lane.vehicles;
    const i = arr.indexOf(veh);
    if (i >= 0) arr.splice(i, 1);
    if (veh.inBox) this._leaveBox(veh);
    veh.lane = veh.next = veh.conn = null;
    veh.active = false;
    veh.v = 0;
    if (!veh.isAmbulance) {
      veh.yielding = false;
      veh.lat = veh.home;
    }
  }

  // ---- signal control

  /** 'priority' (held for the ambulance), 'manual' (operator) or 'auto' (cycle). */
  signalMode(node) {
    return node.preempt ? 'priority' : node.manual ? 'manual' : 'auto';
  }

  /** Routing weight for congestion-aware path finding (see graph.routeLanes). */
  junctionCost(node) {
    return ROUTE_PENALTY[node.level];
  }

  /** Is there slow traffic in `veh`'s path within `range` metres? */
  queueAhead(veh, range) {
    if (!veh.lane) return false;
    for (const o of veh.lane.vehicles) {
      const gap = o.s - veh.s;
      if (o !== veh && gap > 0 && gap < range && o.v < 2.5 && this._blocks(veh, o)) return true;
    }
    return false;
  }

  /** Operator sets one approach to 'r' | 'a' | 'g'. Green forces every other approach red. */
  setSignal(node, lane, light) {
    if (!node.manual) node.manual = new Map(node.inLanes.map((l) => [l, l.light]));
    if (light === 'g') for (const l of node.inLanes) node.manual.set(l, 'r');
    node.manual.set(lane, light);
    // Show it immediately (unless an ambulance currently holds the junction).
    if (!node.preempt) this._applyManual(node);
  }

  /** Hand a junction back to the automatic cycle. */
  setAuto(node) {
    if (!node.manual) return;
    const green = node.inLanes.findIndex((l) => node.manual.get(l) !== 'r');
    node.manual = null;
    if (green >= 0) {
      node.sigIdx = green;
      node.sigT = GREEN - 1; // finish this green through amber, then carry on
    } else {
      node.sigT = GREEN + AMBER; // all-red, then the next approach
    }
  }

  /** Give `lane` a green at `node` and hold it (other approaches clear through amber). */
  preempt(node, lane) {
    if (node.preempt && node.preempt.lane === lane) return;
    const clearing = new Set(node.inLanes.filter((l) => l !== lane && l.light !== 'r'));
    const greenAt = lane.light !== 'r' ? 0 : clearing.size ? PRE_AMBER + 1.2 : 1;
    node.preempt = { lane, t: 0, greenAt, clearing, go: greenAt === 0 };
  }

  /** Ambulance has passed: resume the cycle (or the operator's manual setting). */
  release(node) {
    if (!node.preempt) return;
    const lane = node.preempt.lane;
    node.preempt = null;
    if (!node.manual) {
      node.sigIdx = node.inLanes.indexOf(lane);
      node.sigT = GREEN - 2;
    }
  }

  /** Can `veh` move sideways to `lat` without touching a vehicle alongside it? */
  lateralFree(veh, lat) {
    if (!veh.lane) return true;
    for (const lane of veh.next ? [veh.lane, veh.next] : [veh.lane]) {
      for (const o of lane.vehicles) if (o !== veh && this._latClash(veh, lat, o)) return false;
    }
    return true;
  }

  /** Advance the simulation without rendering (used to pre-warm queues). */
  simulate(seconds, h = 0.05) {
    for (let t = 0; t < seconds; t += h) this._step(h);
    this._syncMeshes();
  }

  update(dt) {
    dt = Math.min(dt, 0.1);
    const steps = Math.max(1, Math.ceil(dt / 0.04));
    for (let i = 0; i < steps; i++) this._step(dt / steps);
    this._syncMeshes();
    this._showSignals();
    this._animateRings(dt);
  }

  // -------------------------------------------------------- simulation

  _step(h) {
    this.time += h;
    this.tick++;
    this._updateSignals(h);

    if (this.pending.length && this.time >= this._nextSpawn) {
      this._nextSpawn = this.time + 0.35;
      const lane = this.spawnLanes[Math.floor(this.rnd() * this.spawnLanes.length)];
      const veh = this.pending[this.pending.length - 1];
      if (this.enter(veh, lane, veh.len / 2, Math.min(veh.v0, 7))) this.pending.pop();
    }

    this._updateYield(h);

    for (const lane of this.graph.lanes) {
      const arr = lane.vehicles;
      for (let i = 0; i < arr.length; i++) {
        const veh = arr[i];
        if (veh.stamp === this.tick) continue;
        veh.stamp = this.tick;
        // Leader = nearest vehicle ahead that is actually in this vehicle's path.
        let j = i - 1;
        while (j >= 0 && !this._blocks(veh, arr[j])) j--;
        if (this._advance(veh, j >= 0 ? arr[j] : null, h)) i--;
      }
    }
    if (this.amb && this.amb.lane) this._reorder(this.amb);

    this._congT += h;
    if (this._congT >= 0.5) {
      this._congT = 0;
      this._measureCongestion();
    }
  }

  _setLight(lane, light) {
    if (lane.light === light) return;
    lane.prevLight = lane.light;
    lane.light = light;
    lane.lightAt = this.time;
  }

  _updateSignals(h) {
    for (const n of this.graph.junctions) {
      const p = n.preempt;
      if (p) {
        // Emergency priority: clear the other approaches, then hold green for the ambulance.
        // The green is only released once cross traffic has left the junction box.
        p.t += h;
        if (!p.go && p.t >= p.greenAt && !this._crossInBox(n, p.lane)) p.go = true;
        for (const lane of n.inLanes) {
          if (lane === p.lane) this._setLight(lane, p.go ? 'g' : 'r');
          else this._setLight(lane, p.clearing.has(lane) && p.t < PRE_AMBER ? 'a' : 'r');
        }
      } else if (n.manual) {
        this._applyManual(n);
      } else {
        n.sigT += h;
        if (n.sigT >= PHASE) {
          n.sigT -= PHASE;
          n.sigIdx = (n.sigIdx + 1) % n.inLanes.length;
        }
        const on = n.sigT < GREEN ? 'g' : n.sigT < GREEN + AMBER ? 'a' : 'r';
        n.inLanes.forEach((lane, i) => this._setLight(lane, i === n.sigIdx ? on : 'r'));
      }
    }
  }

  /** Any vehicle from another approach still crossing the junction? */
  _crossInBox(node, lane) {
    for (const o of node.box) if (o.lane !== lane) return true;
    return false;
  }

  _applyManual(node) {
    for (const lane of node.inLanes) {
      let want = node.manual.get(lane);
      // A manual green waits for cross traffic to clear the box first.
      if (want === 'g' && lane.light !== 'g' && this._crossInBox(node, lane)) want = 'r';
      this._setLight(lane, want);
    }
  }

  // ---- giving way to an emergency ambulance

  /** Is `b` in `a`'s path? Traffic is single file, except that the ambulance and a
   *  vehicle that are laterally clear of each other can be side by side. */
  _blocks(a, b) {
    if (!a.isAmbulance && !b.isAmbulance) return true;
    const amb = a.isAmbulance ? a : b;
    const o = amb === a ? b : a;
    // Mid-junction vehicles heading for another exit cut across: never pass them.
    if (o.inBox && o.lane === amb.lane && o.next !== amb.next) return true;
    return Math.abs(a.lat - b.lat) < (a.w + b.w) / 2 + 0.4;
  }

  /** Last vehicle on `lane` that is in `veh`'s path. */
  _tailFor(veh, lane) {
    const arr = lane.vehicles;
    for (let j = arr.length - 1; j >= 0; j--) if (this._blocks(veh, arr[j])) return arr[j];
    return undefined;
  }

  /** Would moving `mover` sideways to `lat` bring it into a vehicle alongside? */
  _latClash(mover, lat, other) {
    let ds;
    if (mover.lane === other.lane) ds = other.s - mover.s;
    else if (mover.next === other.lane) ds = other.s + mover.lane.L + mover.conn.len - mover.s;
    else if (other.next === mover.lane) ds = -(mover.s + other.lane.L + other.conn.len - other.s);
    else return false;
    if (Math.abs(ds) > (mover.len + other.len) / 2 + 2) return false;
    const after = Math.abs(lat - other.lat);
    return after < (mover.w + other.w) / 2 + 0.6 && after < Math.abs(mover.lat - other.lat);
  }

  _updateYield(h) {
    const amb = this.amb;
    const on = !!(amb && amb.lane && amb.emergency);
    const at = on ? amb.routeBase + amb.s : 0;
    let pass = false;
    for (const veh of this.vehicles) {
      if (!veh.active) continue;
      let giveWay = false;
      const k = on ? amb.routeAt.get(veh.lane) : null;
      if (k && k.i >= amb.routeIdx) {
        const ahead = k.base + veh.s - at; // distance along the ambulance's route
        const lane = veh.lane;
        giveWay =
          ahead > -(amb.len + veh.len) / 2 - 3 && ahead < YIELD_RANGE &&
          !(veh.inBox && veh.next !== amb.route[k.i + 1]) && // turning off the route anyway
          !(!lane.to.isJunction && lane.L - veh.s < 45); // about to leave the map
        if (giveWay && ahead < PASS_RANGE) pass = true;
      }
      if (giveWay && veh.yieldTrip !== this.tripId) {
        veh.yieldTrip = this.tripId;
        this.cleared++;
      }
      veh.yielding = giveWay;
      // Pull over to the left kerb, or drift back to the normal line afterwards.
      const target = giveWay ? KERB_EDGE - veh.w / 2 : veh.home;
      if (veh.lat !== target) {
        const d = target - veh.lat;
        const lat = veh.lat + Math.sign(d) * Math.min(Math.abs(d), 1.7 * h);
        if (!amb || !amb.lane || !this._latClash(veh, lat, amb)) veh.lat = lat;
      }
    }
    this.passNeeded = pass;
  }

  /** Keep the lane list ordered front-to-back when the ambulance passes someone. */
  _reorder(amb) {
    const arr = amb.lane.vehicles;
    let i = arr.indexOf(amb);
    if (i < 0) return;
    while (i > 0 && arr[i - 1].s < amb.s) {
      [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
      i--;
      if (amb.emergency) this.overtaken++;
    }
    while (i < arr.length - 1 && arr[i + 1].s > amb.s) {
      [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
      i++;
    }
  }

  _pickNext(veh, exclude = null) {
    const lane = veh.lane;
    if (veh.route) {
      veh.next = veh.route[veh.routeIdx + 1] || null;
    } else if (!lane.to.isJunction) {
      veh.next = null;
    } else {
      let total = 0;
      for (const o of lane.outs) if (o !== exclude) total += o.to.isJunction ? 1 : 0.55;
      let r = this.rnd() * total;
      veh.next = null;
      for (const o of lane.outs) {
        if (o === exclude) continue;
        veh.next = o;
        r -= o.to.isJunction ? 1 : 0.55;
        if (r <= 0) break;
      }
    }
    veh.conn = veh.next ? lane.conns.get(veh.next) : null;
  }

  // Intelligent Driver Model: smooth following + braking to a standstill gap.
  _constrain(veh, gap, dv, margin) {
    const sStar = veh.s0 + Math.max(0, veh.v * veh.T + (veh.v * dv) / (2 * Math.sqrt(veh.a * veh.b)));
    const g = Math.max(gap, 0.05);
    const acc = Math.max(-veh.b, veh.a * (1 - (veh.v / this._vmax) ** 4)) - veh.a * (sStar / g) ** 2;
    if (acc < this._acc) this._acc = acc;
    if (gap - margin < this._room) this._room = gap - margin;
  }

  _canEnter(veh, dStop) {
    const lane = veh.lane;
    const node = lane.to;
    const box = node.box;
    // Never enter a junction another approach is still clearing. (The two
    // directions through an unsignalised bend never cross, so it does not apply there.)
    if (node.kind === 'junction') for (const o of box) if (o.lane !== lane) return false;
    // Keep the box clear: only go if there is room on the exit road.
    const exit = veh.next;
    const tail = this._tailFor(veh, exit);
    if (tail) {
      let reserved = veh.len + 2;
      for (const o of box) if (o.next === exit) reserved += o.len + 2;
      if (tail.s - tail.len / 2 < reserved) return false;
    }
    if (lane.light === 'g') return true;
    if (lane.light === 'a') return dStop < (veh.v * veh.v) / 6.4; // too late to stop
    // Just switched from green (manual override): too late to stop is still too late.
    if (lane.prevLight === 'g' && this.time - lane.lightAt < 1.2) return dStop < (veh.v * veh.v) / 6.4;
    // Red: an emergency ambulance may creep through once the junction is empty.
    return veh.isAmbulance && veh.emergency && box.length === 0 && dStop < 5 && veh.v < 3;
  }

  _leaveBox(veh) {
    const box = veh.lane.to.box;
    const i = box.indexOf(veh);
    if (i >= 0) box.splice(i, 1);
    veh.inBox = false;
  }

  /** Move one vehicle. Returns true if it left its lane's list. */
  _advance(veh, leader, h) {
    const lane = veh.lane;
    const half = veh.len / 2;
    const front = veh.s + half;
    // Vehicles giving way crawl along the kerb.
    this._vmax = veh.yielding ? veh.v0 * 0.35 : veh.v0;
    this._acc = Math.max(-veh.b, veh.a * (1 - (veh.v / this._vmax) ** 4));
    this._room = Infinity;

    if (leader) this._constrain(veh, leader.s - leader.len / 2 - front, veh.v - leader.v, 0.5);

    if (veh.next) {
      const tail = this._tailFor(veh, veh.next);
      if (tail) {
        const gap = lane.L + veh.conn.len - front + tail.s - tail.len / 2;
        this._constrain(veh, gap, veh.v - tail.v, 0.5);
      }
      if (!veh.inBox) {
        const dStop = lane.L - front;
        // Vehicles giving way wait at the stop line (if they can still stop) so the
        // ambulance never meets one turning across its path.
        const hold = veh.yielding && dStop > (veh.v * veh.v) / 9;
        if (dStop < 70 && (hold || !this._canEnter(veh, dStop))) {
          this._constrain(veh, dStop - 0.8, veh.v, -0.7);
          // Stuck at a green light because the exit is full: take another road.
          if (!veh.route && !veh.yielding && lane.light === 'g' && veh.v < 0.5 && dStop < 6) {
            veh.wait += h;
            if (veh.wait > 7) {
              veh.wait = 0;
              if (lane.outs.length > 1) this._pickNext(veh, veh.next);
            }
          }
        }
      }
    } else if (veh.route) {
      this._constrain(veh, lane.L - front - 1.5, veh.v, 0); // stop at the destination
    }

    const acc = Math.max(-9, Math.min(veh.a, this._acc));
    veh.v = Math.max(0, veh.v + acc * h);
    let ds = veh.v * h;
    if (ds > this._room) {
      ds = Math.max(0, this._room);
      veh.v = ds / h;
    }
    veh.s += ds;

    if (veh.next) {
      if (!veh.inBox && veh.s + half > lane.L) {
        veh.inBox = true;
        lane.to.box.push(veh);
      }
      const total = lane.L + veh.conn.len;
      if (veh.s >= total) {
        lane.vehicles.splice(lane.vehicles.indexOf(veh), 1);
        this._leaveBox(veh);
        veh.s -= total;
        if (veh.route) {
          veh.routeIdx++;
          veh.routeBase += total;
        }
        veh.lane = veh.next;
        veh.lane.vehicles.push(veh);
        veh.wait = 0;
        this._pickNext(veh);
        return true;
      }
      return false;
    }

    if (veh.route) {
      if (veh.v < 0.4 && lane.L - (veh.s + half) < 4 && veh.lat >= veh.parkLat - 0.4) {
        this.remove(veh);
        veh.onArrive?.();
        return true;
      }
      return false;
    }

    if (veh.s + half >= lane.L) {
      this.remove(veh);
      this.pending.unshift(veh);
      return true;
    }
    return false;
  }

  _measureCongestion() {
    for (const n of this.graph.junctions) {
      let q = 0;
      for (const lane of n.inLanes) {
        for (const veh of lane.vehicles) {
          if (!veh.inBox && !veh.isAmbulance && veh.v < 2.5 && lane.L - veh.s < 130) q++;
        }
      }
      n.queue += (q - n.queue) * 0.2;
      // Small hysteresis so the level does not flicker at a threshold.
      const up = n.level === 0 ? MEDIUM_AT : JAMMED_AT;
      const down = n.level === 2 ? JAMMED_AT - 2 : MEDIUM_AT - 1.5;
      if (n.level < 2 && n.queue >= up) n.level++;
      else if (n.level > 0 && n.queue < down) n.level--;
    }
  }

  // ------------------------------------------------------------ visuals

  _syncMeshes() {
    for (const veh of this.vehicles) {
      const mesh = this.meshes[veh.type];
      if (!veh.active) {
        _m.makeScale(0, 0, 0);
        mesh.setMatrixAt(veh.slot, _m);
        continue;
      }
      const lane = veh.lane;
      lanePose(lane, veh.conn, veh.s, veh.pos, veh.dir);
      veh.pos.x += veh.dir.z * veh.lat;
      veh.pos.z -= veh.dir.x * veh.lat;
      // Fade in/out at the edge of the simulated area.
      let sc = 1;
      if (!lane.from.isJunction) sc = Math.min(sc, veh.s / 6);
      if (!lane.to.isJunction) sc = Math.min(sc, (lane.L - veh.s) / 6);
      sc = Math.max(0.01, Math.min(1, sc));
      _m.makeRotationY(Math.atan2(veh.dir.x, veh.dir.z));
      if (sc < 1) _m.scale(_v.set(sc, sc, sc));
      _m.setPosition(veh.pos.x, ROAD_Y, veh.pos.z);
      mesh.setMatrixAt(veh.slot, _m);
    }
    for (const mesh of Object.values(this.meshes)) mesh.instanceMatrix.needsUpdate = true;
  }

  _showSignals() {
    let dirty = false;
    for (const n of this.graph.junctions) {
      for (const lane of n.inLanes) {
        if (lane.light === lane.lightShown) continue;
        lane.lightShown = lane.light;
        dirty = true;
        const lit = LIGHT_IDX[lane.light];
        for (let i = 0; i < 3; i++) {
          this.lamps.setColorAt(lane.sigSlot * 3 + i, _c.set(i === lit ? LAMP_ON[i] : LAMP_OFF[i]));
        }
        this.bars.setColorAt(lane.sigSlot, _c.set(LAMP_ON[lit]));
      }
    }
    if (dirty) {
      this.lamps.instanceColor.needsUpdate = true;
      this.bars.instanceColor.needsUpdate = true;
    }
  }

  _animateRings(dt) {
    for (const n of this.graph.junctions) {
      n.ringFade += ((n.level > 0 ? 1 : 0) - n.ringFade) * Math.min(1, dt * 3);
      const jam = n.level === 2;
      const period = jam ? 1.3 : 2.6;
      const peak = jam ? 0.6 : 0.28;
      n.rings.forEach((ring, i) => {
        ring.visible = n.ringFade > 0.02;
        if (!ring.visible) return;
        const ph = (this.time / period + i * 0.5) % 1;
        ring.scale.setScalar(1 + ph * 0.8);
        ring.material.opacity = peak * (1 - ph) * n.ringFade;
        if (n.level > 0) ring.material.color.set(jam ? 0xff2b2b : 0xffb020);
      });
      n.prioRing.visible = !!n.preempt;
      n.prioRing.material.opacity = 0.45 + 0.25 * Math.sin(this.time * 6);
    }
  }
}
