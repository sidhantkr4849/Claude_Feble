// Bhopal road graph: nodes, two-way roads split into left-hand-traffic lanes,
// and smooth turn connectors through each junction. Pure data + maths (no DOM).
import * as THREE from 'three';

export const ROAD_HALF = 7; // half road width (one lane each way)
export const LANE_OFFSET = 3.5; // lane centre distance from the road centreline
export const JUNCTION_R = 17; // lanes stop this far short of a junction centre
export const ROAD_Y = 0.2; // road surface height above the ground plane

// id, name, x (east), z (south), kind
// 'junction' = signalised intersection, 'bend' = unsignalised corner on a bypass road,
// anything else is a terminal where traffic enters and leaves the map.
const NODE_DEFS = [
  ['LAL', 'Lalghati Square', -300, -170, 'junction'],
  ['ROY', 'Royal Market', -110, -250, 'junction'],
  ['KAM', 'Kamla Park', -130, -70, 'junction'],
  ['ROS', 'Roshanpura Square', 10, 30, 'junction'],
  ['BRD', 'Board Office Square', 200, 110, 'junction'],
  ['MAT', 'Mata Mandir Square', 60, 260, 'junction'],
  ['BAI', 'Bairagarh', -470, -230, 'pickup'],
  ['OLD', 'Old Bhopal', -30, -390, 'pickup'],
  ['KOL', 'Kolar', -150, 400, 'pickup'],
  ['AII', 'AIIMS Bhopal', 370, 270, 'hospital'],
  ['HAM', 'Hamidia Hospital', 40, -250, 'hospital'],
  ['BAN', 'Bansal Hospital', 200, 400, 'hospital'],
  ['JPH', 'JP Hospital', -85, 95, 'hospital'],
  ['PGT', 'Peer Gate', 190, -150, 'bend'],
  ['CHE', 'Chetak Bridge', 350, 20, 'gate'],
];

const EDGE_DEFS = [
  ['BAI', 'LAL', 'Bairagarh Road'],
  ['LAL', 'KAM', 'VIP Road'],
  ['LAL', 'ROY', 'Hamidia Road'],
  ['ROY', 'KAM', 'Moti Masjid Road'],
  ['ROY', 'OLD', 'Chowk Bazaar Road'],
  ['ROY', 'HAM', 'Sultania Road'],
  ['KAM', 'ROS', 'Polytechnic Road'],
  ['ROS', 'JPH', 'Tulsi Nagar Road'],
  ['ROS', 'BRD', 'Link Road No. 1'],
  ['ROS', 'MAT', 'Bhadbhada Road'],
  ['BRD', 'CHE', 'MP Nagar Road'],
  ['BRD', 'AII', 'Hoshangabad Road'],
  ['BRD', 'MAT', 'Link Road No. 2'],
  ['MAT', 'KOL', 'Kolar Road'],
  ['MAT', 'BAN', 'Shahpura Road'],
  // Bypass around Roshanpura Square for congestion-aware routing.
  ['KAM', 'PGT', 'Peer Gate Road'],
  ['PGT', 'BRD', 'Jail Road'],
];

let laneId = 0;

function makeLane(from, to, edge) {
  const dir = to.pos.clone().sub(from.pos).normalize();
  // Left of the direction of travel (x east, z south, seen from above).
  const left = new THREE.Vector3(dir.z, 0, -dir.x);
  const t0 = from.isJunction ? JUNCTION_R : 0;
  const t1 = to.isJunction ? JUNCTION_R : 0;
  const L = edge.length - t0 - t1;
  const p0 = from.pos.clone().addScaledVector(left, LANE_OFFSET).addScaledVector(dir, t0);
  const lane = {
    id: laneId++, from, to, edge, dir, left, p0,
    p1: p0.clone().addScaledVector(dir, L),
    L,
    vehicles: [], // index 0 = front-most
    outs: [],
    conns: new Map(),
    light: 'g',
  };
  from.outLanes.push(lane);
  to.inLanes.push(lane);
  return lane;
}

function bezier(c, t, pos, dir) {
  const u = 1 - t;
  pos.set(0, 0, 0)
    .addScaledVector(c.b0, u * u * u)
    .addScaledVector(c.b1, 3 * u * u * t)
    .addScaledVector(c.b2, 3 * u * t * t)
    .addScaledVector(c.b3, t * t * t);
  if (dir) {
    dir.set(0, 0, 0)
      .addScaledVector(c.b0, -3 * u * u)
      .addScaledVector(c.b1, 3 * u * u - 6 * u * t)
      .addScaledVector(c.b2, 6 * u * t - 3 * t * t)
      .addScaledVector(c.b3, 3 * t * t)
      .normalize();
  }
}

const CONN_N = 24;

function makeConnector(inLane, outLane) {
  const b0 = inLane.p1.clone();
  const b3 = outLane.p0.clone();
  const k = b0.distanceTo(b3) * 0.45;
  const c = {
    b0, b3,
    b1: b0.clone().addScaledVector(inLane.dir, k),
    b2: b3.clone().addScaledVector(outLane.dir, -k),
    cum: new Float32Array(CONN_N + 1),
    len: 0,
  };
  const a = new THREE.Vector3();
  const b = b0.clone();
  for (let i = 1; i <= CONN_N; i++) {
    bezier(c, i / CONN_N, a);
    c.len += a.distanceTo(b);
    c.cum[i] = c.len;
    b.copy(a);
  }
  return c;
}

/** Position + heading at distance s along a lane and (past its end) its turn connector. */
export function lanePose(lane, conn, s, pos, dir) {
  if (s <= lane.L || !conn) {
    pos.copy(lane.p0).addScaledVector(lane.dir, s);
    dir.copy(lane.dir);
    return;
  }
  const u = Math.min(s - lane.L, conn.len);
  let i = 1;
  while (i < CONN_N && conn.cum[i] < u) i++;
  const span = conn.cum[i] - conn.cum[i - 1] || 1;
  bezier(conn, (i - 1 + (u - conn.cum[i - 1]) / span) / CONN_N, pos, dir);
}

export function buildGraph() {
  const nodes = new Map();
  for (const [id, name, x, z, kind] of NODE_DEFS) {
    nodes.set(id, {
      id, name, kind,
      pos: new THREE.Vector3(x, 0, z),
      isJunction: kind === 'junction' || kind === 'bend', // roads meet here (turn connectors)
      edges: [], inLanes: [], outLanes: [],
      box: [], // vehicles currently crossing the junction
      queue: 0, level: 0,
    });
  }

  const edges = [];
  const lanes = [];
  for (const [a, b, name] of EDGE_DEFS) {
    const A = nodes.get(a);
    const B = nodes.get(b);
    const edge = { a: A, b: B, name, length: A.pos.distanceTo(B.pos) };
    edges.push(edge);
    A.edges.push(edge);
    B.edges.push(edge);
    edge.ab = makeLane(A, B, edge);
    edge.ba = makeLane(B, A, edge);
    lanes.push(edge.ab, edge.ba);
  }

  const nodeList = [...nodes.values()];
  const junctions = nodeList.filter((n) => n.kind === 'junction');
  for (const n of nodeList.filter((x) => x.isJunction)) {
    // Signal phases run clockwise around the junction.
    n.inLanes.sort((p, q) => Math.atan2(p.dir.z, p.dir.x) - Math.atan2(q.dir.z, q.dir.x));
    for (const inLane of n.inLanes) {
      for (const outLane of n.outLanes) {
        if (outLane.to === inLane.from) continue; // no U-turns
        inLane.outs.push(outLane);
        inLane.conns.set(outLane, makeConnector(inLane, outLane));
      }
    }
  }

  /**
   * Shortest path as a list of lanes (Dijkstra over road length).
   * `junctionCost(node)` optionally adds a penalty, in metres, for driving through
   * a junction — used for congestion-aware routing.
   */
  function routeLanes(fromId, toId, junctionCost = null) {
    const dist = new Map(nodeList.map((n) => [n, Infinity]));
    const prev = new Map();
    const open = new Set(nodeList);
    dist.set(nodes.get(fromId), 0);
    while (open.size) {
      let cur = null;
      for (const n of open) if (!cur || dist.get(n) < dist.get(cur)) cur = n;
      open.delete(cur);
      if (cur.id === toId || dist.get(cur) === Infinity) break;
      for (const lane of cur.outLanes) {
        const penalty = junctionCost && lane.to.isJunction ? junctionCost(lane.to) : 0;
        const d = dist.get(cur) + lane.edge.length + penalty;
        if (d < dist.get(lane.to)) {
          dist.set(lane.to, d);
          prev.set(lane.to, lane);
        }
      }
    }
    const out = [];
    for (let n = nodes.get(toId); prev.has(n); n = prev.get(n).from) out.unshift(prev.get(n));
    return out;
  }

  return { nodes, nodeList, junctions, edges, lanes, routeLanes, findShortestPath: routeLanes };
}
