// Static Bhopal scenery: ground, Upper Lake, roads, buildings, hospitals, labels.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ROAD_HALF, JUNCTION_R, ROAD_Y } from './graph.js';

const LAKE = { x: -320, z: 50, rx: 185, rz: 150 };
const BOUNDS = { x0: -600, x1: 480, z0: -480, z1: 500 };

function rng(seed) {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

function strip(width, length, mid, yaw, y) {
  const g = new THREE.PlaneGeometry(width, length);
  g.rotateX(-Math.PI / 2);
  g.rotateY(yaw);
  g.translate(mid.x, y, mid.z);
  return g;
}
function disc(r, pos, y) {
  const g = new THREE.CircleGeometry(r, 40);
  g.rotateX(-Math.PI / 2);
  g.translate(pos.x, y, pos.z);
  return g;
}

function distToSegment(x, z, a, b) {
  const ex = b.x - a.x;
  const ez = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez)));
  return Math.hypot(x - a.x - ex * t, z - a.z - ez * t);
}

function inLake(x, z, pad = 1) {
  const dx = (x - LAKE.x) / (LAKE.rx * pad);
  const dz = (z - LAKE.z) / (LAKE.rz * pad);
  return dx * dx + dz * dz < 1;
}

function makeLabel(text, { color = '#ffffff', bg = 'rgba(12,18,30,0.78)', size = 1 } = {}) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = '600 44px system-ui, "Segoe UI", sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 48;
  canvas.width = w;
  canvas.height = 76;
  ctx.font = font;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, 76, 20);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 24, 40);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false }),
  );
  sprite.scale.set((w / 76) * 0.03 * size, 0.03 * size, 1); // constant on-screen size
  sprite.renderOrder = 10;
  return sprite;
}

export function buildCity(scene, graph) {
  const rnd = rng(2024);

  // ---- ground + lake
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000),
    new THREE.MeshStandardMaterial({ color: 0x3a4d3f, roughness: 1 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const lakeGeo = new THREE.CircleGeometry(1, 64);
  lakeGeo.rotateX(-Math.PI / 2);
  const lake = new THREE.Mesh(
    lakeGeo,
    new THREE.MeshStandardMaterial({ color: 0x1d4f7c, roughness: 0.15, metalness: 0.4 }),
  );
  lake.scale.set(LAKE.rx, 1, LAKE.rz);
  lake.position.set(LAKE.x, 0.1, LAKE.z);
  scene.add(lake);
  const lakeLabel = makeLabel('Upper Lake (Bada Talab)', { color: '#9fd4ff', bg: 'rgba(10,30,50,0.55)' });
  lakeLabel.position.set(LAKE.x, 14, LAKE.z);
  scene.add(lakeLabel);

  // ---- roads
  const paths = [];
  const asphalt = [];
  const marks = [];
  for (const e of graph.edges) {
    const dir = e.b.pos.clone().sub(e.a.pos).normalize();
    const yaw = Math.atan2(dir.x, dir.z);
    const mid = e.a.pos.clone().add(e.b.pos).multiplyScalar(0.5);
    paths.push(strip(ROAD_HALF * 2 + 6, e.length, mid, yaw, 0.12));
    asphalt.push(strip(ROAD_HALF * 2, e.length, mid, yaw, ROAD_Y));
    const from = e.a.isJunction ? JUNCTION_R + 4 : 4;
    const to = e.length - (e.b.isJunction ? JUNCTION_R + 4 : 4);
    for (let s = from; s < to; s += 10) {
      marks.push(strip(0.35, 4.5, e.a.pos.clone().addScaledVector(dir, s + 2.25), yaw, ROAD_Y + 0.06));
    }
    for (const side of [-1, 1]) {
      const off = new THREE.Vector3(dir.z, 0, -dir.x).multiplyScalar(side * (ROAD_HALF - 0.4));
      marks.push(strip(0.25, to - from, e.a.pos.clone().addScaledVector(dir, (from + to) / 2).add(off), yaw, ROAD_Y + 0.06));
    }
  }
  for (const n of graph.nodeList) {
    const r = n.isJunction ? JUNCTION_R + 1.5 : 10;
    paths.push(disc(r + 3, n.pos, 0.12));
    asphalt.push(disc(r, n.pos, ROAD_Y + 0.03));
  }
  const add = (geos, color, extra) => {
    const mesh = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial({ color, roughness: 0.92, ...extra }));
    mesh.receiveShadow = true;
    scene.add(mesh);
  };
  add(paths, 0x5b5d63);
  add(asphalt, 0x2b2d33);
  add(marks, 0xd9dbe0, { roughness: 0.6 });

  // ---- buildings + trees
  const clearOfRoads = (x, z, pad) => {
    for (const e of graph.edges) if (distToSegment(x, z, e.a.pos, e.b.pos) < ROAD_HALF + pad) return false;
    return true;
  };
  const nearestYaw = (x, z) => {
    let best = Infinity;
    let yaw = 0;
    for (const e of graph.edges) {
      const d = distToSegment(x, z, e.a.pos, e.b.pos);
      if (d < best) { best = d; yaw = Math.atan2(e.b.pos.x - e.a.pos.x, e.b.pos.z - e.a.pos.z); }
    }
    return yaw;
  };
  const terminals = graph.nodeList.filter((n) => !n.isJunction);
  const near = (id, x, z) => Math.hypot(x - graph.nodes.get(id).pos.x, z - graph.nodes.get(id).pos.z);

  const palette = [0xd9cbb5, 0xc9b79c, 0xe3d6c3, 0xb9a48a, 0xcfd3d6, 0xd8b9a0, 0xa9b4bd, 0xe8dcc0, 0xc98f7a, 0x9fb7a5];
  const buildings = [];
  const trees = [];
  for (let gx = BOUNDS.x0; gx < BOUNDS.x1; gx += 30) {
    for (let gz = BOUNDS.z0; gz < BOUNDS.z1; gz += 30) {
      const x = gx + 15 + (rnd() - 0.5) * 8;
      const z = gz + 15 + (rnd() - 0.5) * 8;
      const w = 12 + rnd() * 10;
      const d = 12 + rnd() * 10;
      const r = Math.hypot(w, d) / 2;
      const blocked =
        inLake(x, z, 1.12) || !clearOfRoads(x, z, 3.5 + r) ||
        terminals.some((t) => Math.hypot(x - t.pos.x, z - t.pos.z) < 48);
      if (blocked || rnd() < 0.22) {
        for (let k = 0; k < 2; k++) {
          const tx = x + (rnd() - 0.5) * 22;
          const tz = z + (rnd() - 0.5) * 22;
          if (!inLake(tx, tz, 1.03) && clearOfRoads(tx, tz, 5)) trees.push({ x: tx, z: tz, s: 0.7 + rnd() * 0.8 });
        }
        continue;
      }
      let h = 6 + rnd() * 10;
      h += rnd() * 28 * Math.max(0, 1 - near('BRD', x, z) / 210); // MP Nagar towers
      h += rnd() * 12 * Math.max(0, 1 - near('ROS', x, z) / 150);
      if (near('ROY', x, z) < 170) h *= 0.7; // low, dense old city
      buildings.push({ x, z, w, d, h, yaw: nearestYaw(x, z), color: palette[Math.floor(rnd() * palette.length)] });
    }
  }

  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();

  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  boxGeo.translate(0, 0.5, 0);
  const bMesh = new THREE.InstancedMesh(boxGeo, new THREE.MeshStandardMaterial({ roughness: 0.88 }), buildings.length);
  buildings.forEach((b, i) => {
    m.compose(new THREE.Vector3(b.x, 0, b.z), q.setFromAxisAngle(up, b.yaw), new THREE.Vector3(b.w, b.h, b.d));
    bMesh.setMatrixAt(i, m);
    bMesh.setColorAt(i, col.set(b.color));
  });
  bMesh.castShadow = bMesh.receiveShadow = true;
  scene.add(bMesh);

  const crown = new THREE.ConeGeometry(3.2, 8, 7);
  crown.translate(0, 6.5, 0);
  const tMesh = new THREE.InstancedMesh(crown, new THREE.MeshStandardMaterial({ color: 0x2f6b3c, roughness: 1 }), trees.length);
  trees.forEach((t, i) => {
    m.compose(new THREE.Vector3(t.x, 0, t.z), q.identity(), new THREE.Vector3(t.s, t.s, t.s));
    tMesh.setMatrixAt(i, m);
  });
  tMesh.castShadow = true;
  scene.add(tMesh);

  // ---- hospitals, pickup beacons, labels
  const white = new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.6 });
  const red = new THREE.MeshStandardMaterial({ color: 0xe0261f, emissive: 0xc01410, emissiveIntensity: 0.9 });
  const cyan = new THREE.MeshStandardMaterial({ color: 0x35e0b8, emissive: 0x1fbf9a, emissiveIntensity: 1.2 });

  for (const n of graph.nodeList) {
    if (n.isJunction) {
      const label = makeLabel(n.name, { size: 0.85 });
      label.position.set(n.pos.x, 26, n.pos.z);
      scene.add(label);
      continue;
    }
    const out = n.pos.clone().sub(n.edges[0].a === n ? n.edges[0].b.pos : n.edges[0].a.pos).normalize();
    const site = n.pos.clone().addScaledVector(out, 30);
    const yaw = Math.atan2(out.x, out.z);
    if (n.kind === 'hospital') {
      const g = new THREE.Group();
      const block = new THREE.Mesh(new THREE.BoxGeometry(34, 18, 16), white);
      block.position.y = 9;
      const wing = new THREE.Mesh(new THREE.BoxGeometry(12, 11, 14), white);
      wing.position.set(-11, 5.5, -13);
      block.castShadow = wing.castShadow = block.receiveShadow = true;
      g.add(block, wing);
      for (const [w, h, d, x, y, z] of [
        [8, 2.4, 0.4, 0, 13, -8.2], [2.4, 8, 0.4, 0, 13, -8.2], // facade cross (faces the road)
        [9, 0.4, 2.6, 6, 18.2, 0], [2.6, 0.4, 9, 6, 18.2, 0], // roof cross
      ]) {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), red);
        bar.position.set(x, y, z);
        g.add(bar);
      }
      g.position.copy(site);
      g.rotation.y = yaw;
      scene.add(g);
      const label = makeLabel('✚ ' + n.name, { color: '#ffffff', bg: 'rgba(190,28,24,0.88)', size: 1.1 });
      label.position.set(site.x, 34, site.z);
      scene.add(label);
    } else {
      if (n.kind === 'pickup') {
        const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 16, 12), cyan);
        beacon.position.set(site.x, 8, site.z);
        scene.add(beacon);
      }
      const label = makeLabel(n.kind === 'pickup' ? '● ' + n.name : n.name, {
        color: n.kind === 'pickup' ? '#06231c' : '#cfd6e4',
        bg: n.kind === 'pickup' ? 'rgba(53,224,184,0.9)' : 'rgba(12,18,30,0.6)',
        size: n.kind === 'pickup' ? 1.1 : 0.8,
      });
      label.position.set(site.x, n.kind === 'pickup' ? 24 : 16, site.z);
      scene.add(label);
    }
  }
}
