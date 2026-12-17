// Headless checks of the traffic + ambulance simulation.
//   1. Routine runs: no overlaps, no broken turns, left-hand driving, every route completes.
//   2. Emergency runs: signal priority, overtaking, collision avoidance, signals restored.
//   3. Manual signal control: red holds traffic, green releases it, auto resumes the cycle.
import * as THREE from 'three';
import { buildGraph } from '../src/graph.js';
import { Traffic } from '../src/traffic.js';
import { Ambulance, PICKUPS, HOSPITALS } from '../src/ambulance.js';

const DT = 1 / 30;
const COUNT = +process.env.COUNT || 110;
let failures = 0;
const check = (ok, msg) => {
  if (!ok) {
    failures++;
    console.log('   FAIL: ' + msg);
  }
};

function obbPenetration(a, b) {
  // 2D separating-axis test; returns overlap depth (<= 0 means apart).
  const dx = b.pos.x - a.pos.x;
  const dz = b.pos.z - a.pos.z;
  if (dx * dx + dz * dz > 200) return -1;
  let min = Infinity;
  for (const v of [a, b]) {
    for (const [ax, az] of [[v.dir.x, v.dir.z], [v.dir.z, -v.dir.x]]) {
      const ext = (o) =>
        Math.abs(o.dir.x * ax + o.dir.z * az) * (o.len / 2) + Math.abs(o.dir.z * ax - o.dir.x * az) * (o.w / 2);
      min = Math.min(min, ext(a) + ext(b) - Math.abs(dx * ax + dz * az));
      if (min <= 0) return min;
    }
  }
  return min;
}

function world(seed) {
  const graph = buildGraph();
  const scene = new THREE.Scene();
  const traffic = new Traffic(graph, scene, { count: COUNT, seed });
  traffic.simulate(50);
  const amb = new Ambulance(scene, graph, traffic);
  return { graph, traffic, amb };
}

/** Per-step safety monitor shared by every scenario. */
function monitor({ graph, traffic, amb }) {
  const st = { overlaps: 0, worst: 0, worstInfo: '', badTurns: 0, wrongSide: 0, unsafeGreens: 0, step: 0 };
  const yaw = new Map();
  const lit = new Map();
  return {
    st,
    tick() {
      // An overridden approach (manual or ambulance priority) may only go green once
      // cross traffic has left the junction box.
      for (const n of graph.junctions) {
        for (const l of n.inLanes) {
          if (l.light === 'g' && lit.get(l) !== 'g' && traffic.signalMode(n) !== 'auto' && n.box.some((o) => o.lane !== l)) {
            st.unsafeGreens++;
          }
          lit.set(l, l.light);
        }
      }
      for (const v of traffic.vehicles) {
        if (!v.active) { yaw.delete(v); continue; }
        const y = Math.atan2(v.dir.x, v.dir.z);
        if (yaw.has(v)) {
          let d = Math.abs(y - yaw.get(v));
          if (d > Math.PI) d = 2 * Math.PI - d;
          if (d > 0.35) st.badTurns++;
        }
        yaw.set(v, y);
        if (v.s <= v.lane.L) {
          const e = v.lane.edge;
          const side = (v.pos.x - e.a.pos.x) * v.lane.left.x + (v.pos.z - e.a.pos.z) * v.lane.left.z;
          if (side < 0.5) st.wrongSide++;
        }
      }
      if (st.step++ % 3) return;
      const all = traffic.vehicles.filter((v) => v.active);
      if (amb.state === 'enroute') all.push({ ...amb.veh, pos: amb.position });
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          const pen = obbPenetration(all[i], all[j]);
          if (pen > 0.12) {
            st.overlaps++;
            if (pen > st.worst) {
              st.worst = pen;
              st.worstInfo = `${all[i].type}(box:${all[i].inBox},lat:${all[i].lat.toFixed(1)}) vs ` +
                `${all[j].type}(box:${all[j].inBox},lat:${all[j].lat.toFixed(1)}) near ${all[j].lane.to.name}`;
            }
          }
        }
      }
    },
    report(label) {
      check(st.overlaps === 0, `${label}: ${st.overlaps} overlaps, worst ${st.worst.toFixed(2)} m — ${st.worstInfo}`);
      check(st.badTurns === 0, `${label}: ${st.badTurns} heading jumps`);
      check(st.wrongSide === 0, `${label}: ${st.wrongSide} right-of-centre samples`);
      check(st.unsafeGreens === 0, `${label}: ${st.unsafeGreens} overridden greens released with cross traffic in the box`);
    },
  };
}

function trip(pickup, hospital, seed, { emergency, setup, during } = {}) {
  const w = world(seed);
  const { graph, traffic, amb } = w;
  const mon = monitor(w);
  setup?.(w);
  amb.setRoute(pickup, hospital);
  amb.setEmergency(!!emergency);
  amb.dispatch();
  during?.(w);

  const r = { arrival: null, redEntries: 0, minLat: 0, maxHeld: 0, cleared: 0, overtaken: 0, savedLive: 0 };
  let wasInBox = false;
  let t = 0;
  for (; t < 600 && (r.arrival === null || t < r.arrival + 45); t += DT) {
    traffic.update(DT);
    amb.update(DT);
    mon.tick();
    const v = amb.veh;
    if (amb.state === 'enroute') {
      if (v.inBox && !wasInBox && v.lane.light !== 'g') r.redEntries++;
      wasInBox = v.inBox;
      if (v.routeIdx > 0 && v.routeIdx < amb.route.length - 1) r.minLat = Math.min(r.minLat, v.lat);
      r.maxHeld = Math.max(r.maxHeld, graph.junctions.filter((n) => n.preempt).length);
      r.savedLive = Math.max(r.savedLive, amb.timeSaved);
    }
    if (amb.state === 'arrived' && r.arrival === null) {
      r.arrival = t;
      r.cleared = traffic.cleared;
      r.overtaken = traffic.overtaken;
    }
  }
  const label = `${pickup}->${hospital}${emergency ? ' EMERGENCY' : ''}`;
  mon.report(label);
  check(r.arrival !== null, `${label}: ambulance never arrived`);
  check(graph.junctions.every((n) => !n.preempt), `${label}: a junction is still held after the trip`);
  check(traffic.vehicles.every((v) => !v.yielding), `${label}: vehicles still giving way after the trip`);
  r.w = w;
  return r;
}

// ---------------------------------------------------------------- 1 + 2

console.log('Routine vs emergency trips');
let seed = 11;
let totalOvertaken = 0;
for (const p of PICKUPS) {
  for (const h of HOSPITALS) {
    const s = seed++;
    const base = trip(p.id, h.id, s);
    const emg = trip(p.id, h.id, s, { emergency: true });
    totalOvertaken += emg.overtaken;
    console.log(
      `  ${p.id}->${h.id}: routine ${base.arrival?.toFixed(0)}s (est. ${base.w.amb.baseline.toFixed(0)}s, queue delay ${base.w.amb.queueDelay.toFixed(0)}s)` +
        ` | emergency ${emg.arrival?.toFixed(0)}s (delay ${emg.w.amb.queueDelay.toFixed(0)}s, junctions cleared ${emg.w.amb.junctionsCleared}/${emg.w.amb.junctions.length}, saved ${emg.w.amb.timeSaved.toFixed(0)}s),` +
        ` cleared ${emg.cleared}, overtaken ${emg.overtaken}, junctions held at once ${emg.maxHeld},` +
        ` entered on non-green ${emg.redEntries}, passing line ${emg.minLat.toFixed(1)} m`,
    );
    check(emg.redEntries === 0, `${p.id}->${h.id}: emergency ambulance entered a junction without a green`);
    check(emg.arrival < base.arrival, `${p.id}->${h.id}: emergency run was not faster`);
    check(emg.maxHeld > 0, `${p.id}->${h.id}: no signal was pre-empted`);
    check(emg.w.amb.timeSaved > 0 && emg.w.amb.queueDelay < base.w.amb.queueDelay + 1, `${p.id}->${h.id}: KPIs show no benefit`);
    check(emg.w.amb.junctionsCleared > 0, `${p.id}->${h.id}: no junction counted as cleared`);
    check(base.w.amb.junctionsCleared === 0, `${p.id}->${h.id}: routine run counted cleared junctions`);
    check(base.cleared === 0 && base.overtaken === 0 && base.maxHeld === 0, `${p.id}->${h.id}: routine run used priority`);
  }
}
check(totalOvertaken > 20, `ambulance overtook only ${totalOvertaken} vehicles across all emergency runs`);

// Signals go back to cycling after an emergency run.
{
  const { w } = trip('BAI', 'AII', 31, { emergency: true });
  const greens = new Map(w.graph.junctions.map((n) => [n, new Set()]));
  for (let t = 0; t < 90; t += DT) {
    w.traffic.update(DT);
    for (const n of w.graph.junctions) for (const l of n.inLanes) if (l.light === 'g') greens.get(n).add(l);
  }
  for (const n of w.graph.junctions) {
    check(greens.get(n).size === n.inLanes.length, `${n.name}: cycle did not resume (${greens.get(n).size}/${n.inLanes.length} approaches served)`);
  }
  console.log('  signals resumed their normal cycle after the ambulance passed');
}

// Priority overriding a junction the operator holds at red, then handing it back.
{
  let node;
  const r = trip('BAI', 'AII', 32, {
    emergency: true,
    setup: ({ graph, traffic }) => {
      node = graph.nodes.get('ROS');
      for (const l of node.inLanes) traffic.setSignal(node, l, 'r');
    },
  });
  check(r.arrival !== null && r.redEntries === 0, 'priority did not override a manually red junction');
  check(r.w.traffic.signalMode(node) === 'manual' && node.inLanes.every((l) => l.light === 'r'), 'manual setting not restored after the ambulance passed');
  console.log(`  priority overrode a manual all-red at ${node.name} and handed it back (arrival ${r.arrival?.toFixed(0)}s)`);
}

// Emergency switched on, off and on again mid-trip.
{
  const w = world(33);
  const mon = monitor(w);
  w.amb.dispatch();
  let t = 0;
  for (; t < 400 && w.amb.state !== 'arrived'; t += DT) {
    if (Math.abs(t - 25) < DT / 2) w.amb.setEmergency(true);
    if (Math.abs(t - 45) < DT / 2) w.amb.setEmergency(false);
    if (Math.abs(t - 55) < DT / 2) w.amb.setEmergency(true);
    w.traffic.update(DT);
    w.amb.update(DT);
    mon.tick();
  }
  mon.report('toggle mid-trip');
  check(w.amb.state === 'arrived', 'toggle mid-trip: never arrived');
  console.log(`  emergency toggled on/off/on mid-trip: arrived at ${t.toFixed(0)}s`);
}

// -------------------------------------------------------------------- 3

console.log('Manual signal control');
{
  const w = world(41);
  const { graph, traffic } = w;
  const mon = monitor(w);
  const node = graph.nodes.get('BRD');
  const lane = node.inLanes[0];
  const seen = new Set();
  const entries = new Map();
  const run = (secs) => {
    entries.clear();
    for (let t = 0; t < secs; t += DT) {
      traffic.update(DT);
      mon.tick();
      for (const v of node.box) {
        if (!seen.has(v)) entries.set(v.lane, (entries.get(v.lane) || 0) + 1);
      }
      seen.clear();
      for (const v of node.box) seen.add(v);
    }
  };

  for (const l of node.inLanes) traffic.setSignal(node, l, 'r');
  run(4); // let anything already committed clear
  run(40);
  const allRed = [...entries.values()].reduce((a, b) => a + b, 0);
  check(traffic.signalMode(node) === 'manual', 'junction not in manual mode');
  check(allRed === 0, `${allRed} vehicles crossed a junction held at red`);
  console.log(`  all approaches red for 40s: ${allRed} vehicles entered`);

  traffic.setSignal(node, lane, 'g');
  run(30);
  const fromGreen = entries.get(lane) || 0;
  const fromOthers = [...entries].filter(([l]) => l !== lane).reduce((a, [, n]) => a + n, 0);
  check(lane.light === 'g' && node.inLanes.every((l) => l === lane || l.light === 'r'), 'manual green did not hold the others at red');
  check(fromGreen > 0 && fromOthers === 0, `manual green: ${fromGreen} from the green approach, ${fromOthers} from red ones`);
  console.log(`  one approach green for 30s: ${fromGreen} entered from it, ${fromOthers} from the red approaches`);

  traffic.setSignal(node, lane, 'a');
  run(1);
  check(lane.light === 'a', 'manual yellow not shown');
  traffic.setSignal(node, lane, 'r');
  run(1);
  check(lane.light === 'r', 'manual red not shown');

  traffic.setAuto(node);
  const greens = new Set();
  for (let t = 0; t < 80; t += DT) {
    traffic.update(DT);
    mon.tick();
    for (const l of node.inLanes) if (l.light === 'g') greens.add(l);
  }
  check(traffic.signalMode(node) === 'auto' && greens.size === node.inLanes.length, 'automatic cycle did not resume');
  console.log(`  back to automatic: ${greens.size}/${node.inLanes.length} approaches served in 80s`);
  mon.report('manual control');
}

// -------------------------------------------------------------------- 4

console.log('Per-junction clearance and smart routing');
{
  // Routine drive, operator clears just one junction on the route.
  let node;
  const r = trip('BAI', 'AII', 51, {
    during: ({ graph, traffic, amb }) => {
      node = graph.nodes.get('KAM');
      check(amb.clearJunction(node) && amb.junctionState(node) === 'manual', 'clearJunction refused a junction on the route');
      check(!amb.clearJunction(graph.nodes.get('ROY')), 'clearJunction accepted a junction that is not on the route');
      check(traffic.signalMode(node) === 'priority', 'cleared junction is not held');
    },
  });
  check(r.w.amb.junctionsCleared === 1, `one cleared junction expected, got ${r.w.amb.junctionsCleared}`);
  check(r.w.traffic.signalMode(node) === 'auto', 'cleared junction did not return to automatic');
  console.log(`  routine drive with ${node.name} cleared by the operator: arrival ${r.arrival?.toFixed(0)}s, junctions cleared ${r.w.amb.junctionsCleared}, max held ${r.maxHeld}`);
}
{
  // Clear then hand back before the ambulance gets there.
  const w = world(52);
  const node = w.graph.nodes.get('ROS');
  w.amb.dispatch();
  w.amb.clearJunction(node);
  for (let t = 0; t < 5; t += DT) { w.traffic.update(DT); w.amb.update(DT); }
  check(w.traffic.signalMode(node) === 'priority', 'junction not held after Clear');
  w.amb.autoJunction(node);
  w.amb.update(DT);
  check(w.traffic.signalMode(node) === 'auto' && w.amb.junctionState(node) === 'ahead', 'Auto did not hand the junction back');
  console.log('  Clear / Auto toggle holds and releases a single junction');
}
{
  // Smart routing must go around a jammed junction and still complete safely.
  const w = world(53);
  const { graph, traffic, amb } = w;
  const ros = graph.nodes.get('ROS');
  const direct = graph.routeLanes('BAI', 'AII').map((l) => l.to.id).join('>');
  for (const n of graph.junctions) { n.level = 0; n.queue = 0; }
  ros.level = 2;
  ros.queue = 30;
  amb.setSmartRouting(true);
  const smart = amb.route.map((l) => l.to.id).join('>');
  check(!smart.includes('ROS') && amb.detour?.avoided.some((a) => a.node === ros), `smart route did not avoid the jam: ${smart}`);
  console.log(`  direct ${direct} | smart (Roshanpura jammed) ${smart}, +${amb.detour?.extra.toFixed(0)} m via ${amb.detour?.via.map((n) => n.name).join(', ')}`);
  amb.setSmartRouting(false);
  check(amb.route.map((l) => l.to.id).join('>') === direct && !amb.detour, 'turning smart routing off did not restore the shortest route');
}
for (const [p, h] of [['BAI', 'AII'], ['OLD', 'BAN'], ['KOL', 'HAM']]) {
  const r = trip(p, h, 54, { emergency: true, setup: ({ amb }) => amb.setSmartRouting(true) });
  const a = r.w.amb;
  console.log(`  ${p}->${h} smart + emergency: arrival ${r.arrival?.toFixed(0)}s via ${a.route.map((l) => l.to.id).join('>')}` +
    (a.detour ? ` (avoiding ${a.detour.avoided.map((x) => x.node.name).join(', ') || 'nothing'}, +${a.detour.extra.toFixed(0)} m)` : ' (shortest route)'));
}

console.log(failures ? `FAIL (${failures})` : 'PASS');
process.exit(failures ? 1 : 0);
