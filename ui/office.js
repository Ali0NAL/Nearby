// 3B görünüm: ağdaki herkesin oturduğu sanal bir oda.
//
// Sahne yalnızca çizimden sorumludur; kim nerede oturuyor, kim kime ne gönderdi gibi bilgiler
// main.js'ten gelir (setPeople, message, typing, syncTransfers). Three.js uygulamanın
// içinde (ui/vendor) durur: internet gerekmez ve CSP dışarıdan betik yüklemeye izin vermez.

import * as THREE from './vendor/three.module.min.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { t, LOCALE } from './i18n.js';

// ───────────────────────────── Oda düzeni (metre) ─────────────────────────────
// x: doğu, z: güney. Oda, masada yer gereken kişi sayısına göre üç boydan birini alır (TIERS):
// küçük (tek masa), orta (iki masa), büyük (üç masa). Masalar her boyda aynı yerde durur;
// oda büyüdükçe kuzeye doğru yeni masa eklenir. Böylece ağda düz sayı olarak paylaşılan
// koltuk numaraları her boyda aynı koltuğu gösterir. Batı tarafında kanepeli bir oturma
// köşesi, kuzey duvarında pano ve kitaplık, doğu duvarında pencereler bulunur.

const TOP = 0.76;                       // masa üst yüzeyinin yüksekliği
const SEAT_GAP = 0.46;                  // masa kenarından koltuk merkezine
const ROOM_H = 3.0;                     // tavan yüksekliği
const TX = 1.2;                         // masaların ortası (batıda oturma köşesine yer kalır)

// Masalar: merkez, boyut; `axis` uzun kenarın yönü.
const T = {
  m1: { cx: TX, cz: 1.6, len: 3.6, wid: 1.5, axis: 'x', zone: 'Masa 1' },
  m2: { cx: TX, cz: -1.8, len: 3.6, wid: 1.5, axis: 'x', zone: 'Masa 2' },
  m3: { cx: TX, cz: -5.2, len: 4.8, wid: 1.5, axis: 'x', zone: 'Uzun masa' },
};

// Koltuk: masanın hangi kenarında (n/s/w/e) ve kenar boyunca nerede. Yön: kişi masaya bakar.
function seatAt(t, edge, along) {
  const hl = t.axis === 'x' ? t.wid / 2 : t.len / 2;   // z yönünde yarı boy
  const hx = t.axis === 'x' ? t.len / 2 : t.wid / 2;   // x yönünde yarı boy
  if (edge === 'n') return { x: t.cx + along, z: t.cz - hl - SEAT_GAP, rot: 0 };
  if (edge === 's') return { x: t.cx + along, z: t.cz + hl + SEAT_GAP, rot: Math.PI };
  if (edge === 'w') return { x: t.cx - hx - SEAT_GAP, z: t.cz + along, rot: Math.PI / 2 };
  return { x: t.cx + hx + SEAT_GAP, z: t.cz + along, rot: -Math.PI / 2 };
}

// Numaralı koltuklar: 1–6 Masa 1, 7–12 Masa 2, 13–20 Uzun masa (her masada önce kuzey sırası).
// Numara ağda paylaşıldığı için sıra değişmemeli; yeni koltuklar ancak sona eklenebilir.
const ROW3 = [-1.15, 0, 1.15];
const ROW4 = [-1.8, -0.6, 0.6, 1.8];
const SEAT_DEFS = [
  ...ROW3.map((a) => [T.m1, 'n', a]), ...ROW3.map((a) => [T.m1, 's', a]),
  ...ROW3.map((a) => [T.m2, 'n', a]), ...ROW3.map((a) => [T.m2, 's', a]),
  ...ROW4.map((a) => [T.m3, 'n', a]), ...ROW4.map((a) => [T.m3, 's', a]),
];
export const SEATS = SEAT_DEFS.map(([t, edge, along], i) => {
  const k = SEAT_DEFS.slice(0, i + 1).filter((d) => d[0] === t).length;
  const single = SEAT_DEFS.filter((d) => d[0] === t).length === 1;
  return { ...seatAt(t, edge, along), n: i + 1, table: t, name: single ? t.zone : `${t.zone} · ${k}` };
});
/** Koltuğun ekranda görünen adı, ör. "Masa 1 · 3" ya da "Uzun masa · 2". */
// Bildirim metinlerinin içine de girdiği için burada çevrilir.
export const seatName = (n) => t(SEATS[n - 1]?.name || `Koltuk ${n}`);

// Oda boyları: `seats` o boyda kullanılabilen koltuk sayısı (1..seats). Duvarlar (x0..x1,
// z0..z1) masaların çevresine göre ayarlıdır; güney duvarı hep aynı yerde durur.
const TIERS = [
  { id: 'small', seats: 6, tables: [T.m1], x0: -3.8, x1: 4.4, z0: -1.4, z1: 4.6 },
  { id: 'medium', seats: 12, tables: [T.m1, T.m2], x0: -4.6, x1: 5.0, z0: -4.6, z1: 4.6 },
  { id: 'large', seats: 20, tables: [T.m1, T.m2, T.m3], x0: -4.6, x1: 5.0, z0: -8.3, z1: 4.6 },
];
/** Gereken koltuk sayısına (kişi sayısı ya da seçilmiş en büyük koltuk numarası) yeten en küçük oda. */
export const tierFor = (need) => TIERS.find((t) => need <= t.seats) || TIERS[TIERS.length - 1];

// ───────────────────────────── Yardımcılar ─────────────────────────────

function hash(id) {
  let h = 2166136261;
  for (const c of String(id)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp01 = (t) => Math.min(1, Math.max(0, t));

function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

const UP = new THREE.Vector3(0, 1, 0);
/** a → b arasında yuvarlak uçlu uzuv (kol, bacak). */
function limb(a, b, r, mat) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len), 4, 10), mat);
  m.position.copy(a).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(UP, dir.normalize());
  return m;
}

const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

const STATUS_ICON = { busy: '📅', focus: '🎧', away: '☕' };
const STATUS_LABEL = { busy: 'Meşgul', focus: 'Odakta', away: 'Dışarıda' };

// Kişi renkleri: parmak izinden türetilir, her bilgisayarda aynı kişi aynı görünür.
const SKINS = [0xf2c9a8, 0xe8b48f, 0xd49a6a, 0xa86f48, 0xf6d5bd, 0x8a5636];
const HAIRS = [0x2b1d16, 0x4a2f1f, 0x15110f, 0x8a5a2b, 0xc9a25a, 0x5c5c66, 0x6b2c1a];
const PANTS = [0x2d3550, 0x3a3a42, 0x24324a, 0x4b4038];

// ───────────────────────────── Sahne ─────────────────────────────

/**
 * @param {HTMLElement} root  sahnenin çizileceği kutu
 * @param {{ onPerson?: (fp: string) => void, onSeat?: (n: number) => void }} hooks
 */
export function createOffice(root, hooks = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.domElement.className = 'office-gl';
  root.appendChild(renderer.domElement);

  const labelsEl = document.createElement('div');
  labelsEl.className = 'office-labels';
  root.appendChild(labelsEl);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 120);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  // Sağ tuşla (ya da Shift+sürükle) zeminde kaydırılır; hedef odanın içinde kalır.
  controls.enablePan = true;
  controls.screenSpacePanning = false;
  controls.panSpeed = 0.8;
  controls.minDistance = 3;
  controls.maxDistance = 30;
  controls.minPolarAngle = 0.2;
  controls.maxPolarAngle = 1.4;
  controls.rotateSpeed = 0.7;

  // ── Malzemeler (renkleri temaya göre applyPalette belirler)
  const M = {
    floor: new THREE.MeshStandardMaterial({ roughness: 0.92 }),
    rug: new THREE.MeshStandardMaterial({ roughness: 1 }),
    wall: new THREE.MeshStandardMaterial({ roughness: 0.95 }),
    wood: new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.02 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x2b2e3a, roughness: 0.45, metalness: 0.6 }),
    chair: new THREE.MeshStandardMaterial({ color: 0x343748, roughness: 0.7 }),
    cushion: new THREE.MeshStandardMaterial({ color: 0x4a4e66, roughness: 0.85 }),
    laptop: new THREE.MeshStandardMaterial({ color: 0xb8bcc8, roughness: 0.35, metalness: 0.7 }),
    pot: new THREE.MeshStandardMaterial({ color: 0xe9e4da, roughness: 0.8 }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x3f9b5b, roughness: 0.8, flatShading: true }),
    leaf2: new THREE.MeshStandardMaterial({ color: 0x5bb56d, roughness: 0.8, flatShading: true }),
    lamp: new THREE.MeshStandardMaterial({ color: 0x24262f, roughness: 0.5, metalness: 0.4 }),
    lampGlow: new THREE.MeshBasicMaterial({ color: 0xfff1d6 }),
    window: new THREE.MeshBasicMaterial({ color: 0xcfe8ff }),
    windowFrame: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }),
    accent: new THREE.MeshStandardMaterial({ roughness: 0.5 }),
    ring: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide }),
    headset: new THREE.MeshStandardMaterial({ color: 0x1f2130, roughness: 0.4, metalness: 0.3 }),
    paper: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, side: THREE.DoubleSide, emissive: 0x9aa4ff, emissiveIntensity: 0.15 }),
    trim: new THREE.MeshStandardMaterial({ color: 0x5a5650, roughness: 0.8 }),
    door: new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    doorFrame: new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    deskWood: new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    carpet: new THREE.MeshStandardMaterial({ roughness: 1 }),
    sofa: new THREE.MeshStandardMaterial({ roughness: 0.9 }),
    sofaCushion: new THREE.MeshStandardMaterial({ roughness: 0.95 }),
    shade: new THREE.MeshStandardMaterial({ color: 0xf3ead8, roughness: 0.8, side: THREE.DoubleSide, emissive: 0xffd9a0, emissiveIntensity: 0 }),
    book1: new THREE.MeshStandardMaterial({ color: 0xc8553d, roughness: 0.8 }),
    book2: new THREE.MeshStandardMaterial({ color: 0x3d6fb6, roughness: 0.8 }),
    book3: new THREE.MeshStandardMaterial({ color: 0xe0b44c, roughness: 0.8 }),
    book4: new THREE.MeshStandardMaterial({ color: 0x4f8a6a, roughness: 0.8 }),
  };

  // ── Işıklar (güneşin yeri ve gölge alanı oda boyuna göre buildRoom'da ayarlanır)
  const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8577, 1.5);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 45;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 4;
  scene.add(sun, sun.target);
  // Masaların üstündeki sarkıt lambaların ışığı (koyu temada belirginleşir); odayla birlikte kurulur.
  let lampLights = [];
  const lampLevel = () => (pal ? (pal.dark ? 5 : 1.2) : 0);

  // ── Kuzey duvarında canlı pano. Oda boyu değişince yalnızca yeri değişir.
  const boardCanvas = document.createElement('canvas');
  boardCanvas.width = 1024; boardCanvas.height = 512;
  const boardTex = new THREE.CanvasTexture(boardCanvas);
  boardTex.colorSpace = THREE.SRGBColorSpace;
  boardTex.anisotropy = 4;
  const board = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 1.0), new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false }));
  scene.add(board);
  let boardSig = '';

  // ── Oda: zemin, duvarlar, masalar ve süsler tek bir grupta durur. Oda boyu değişince grup
  // atılır (geometriler ve odaya özel malzemeler bırakılır) ve yeni boyla baştan kurulur.
  // Koltuklar (slots) odadan bağımsızdır: hep aynı yerdedir, boya göre gösterilir/gizlenir.
  let room = null;
  let R = null;                                   // etkin oda boyu (TIERS'ten biri)
  const CAM_HOME = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
  // Masada yeri olmayan (koltuğu bilinmeyen) birinin olayları kapıdan gelir/gider.
  const DOOR = new THREE.Vector3();
  const add = (o) => { room.add(o); return o; };

  function clearRoom() {
    if (!room) return;
    scene.remove(room);
    room.traverse((o) => {
      o.geometry?.dispose();
      if (o.material?.userData.own) { o.material.map?.dispose(); o.material.dispose(); }
      if (o.isLight) o.dispose?.();
    });
    room = null;
  }

  function box(w, h, d, mat, x, y, z, parent = room) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    parent.add(m);
    return m;
  }

  function rugAt(x, z, w, d, r = 0.4, mat = M.rug) {
    const rug = new THREE.Mesh(new THREE.ShapeGeometry(roundedRect(w, d, r)), mat);
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(x, 0.004, z);
    rug.receiveShadow = true;
    add(rug);
  }

  // Duvara yapışık düzlem (iç yüze bakar). wall: 'w' | 'e' | 'n' | 's'; `at` duvar boyunca konum.
  function onWall(wall, at, y, w, h, mat, off = 0.012) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    if (wall === 'w') { m.position.set(R.x0 + off, y, at); m.rotation.y = Math.PI / 2; }
    if (wall === 'e') { m.position.set(R.x1 - off, y, at); m.rotation.y = -Math.PI / 2; }
    if (wall === 'n') { m.position.set(at, y, R.z0 + off); }
    if (wall === 's') { m.position.set(at, y, R.z1 - off); m.rotation.y = Math.PI; }
    return add(m);
  }

  // ── Masalar
  function buildTable(t) {
    const sx = t.axis === 'x' ? t.len : t.wid;
    const sz = t.axis === 'x' ? t.wid : t.len;
    const top = new THREE.Mesh(
      new THREE.ExtrudeGeometry(roundedRect(sx, sz, 0.14), {
        depth: 0.045, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 3, curveSegments: 10,
      }),
      M.wood,
    );
    top.geometry.rotateX(-Math.PI / 2);
    top.position.set(t.cx, TOP - 0.057, t.cz);
    top.castShadow = true;
    top.receiveShadow = true;
    add(top);
    const long = t.axis === 'x' ? sx : sz;
    const short = t.axis === 'x' ? sz : sx;
    for (const u of [-long / 2 + 0.45, long / 2 - 0.45]) {
      box(t.axis === 'x' ? 0.07 : short - 0.5, TOP - 0.06, t.axis === 'x' ? short - 0.5 : 0.07, M.metal,
        t.cx + (t.axis === 'x' ? u : 0), (TOP - 0.06) / 2, t.cz + (t.axis === 'x' ? 0 : u));
    }
    const hub = new THREE.Mesh(new THREE.BoxGeometry(t.axis === 'x' ? 0.9 : 0.16, 0.025, t.axis === 'x' ? 0.16 : 0.9), M.metal);
    hub.position.set(t.cx, TOP + 0.012, t.cz);
    add(hub);
    // Sarkıt lambalar
    for (const u of long > 4 ? [-1.4, 1.4] : [-0.9, 0.9]) {
      const x = t.cx + (t.axis === 'x' ? u : 0), z = t.cz + (t.axis === 'x' ? 0 : u);
      const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.36, 0.2, 32, 1, true), M.lamp);
      shade.position.set(x, 2.05, z);
      add(shade);
      const glow = new THREE.Mesh(new THREE.CircleGeometry(0.34, 32), M.lampGlow);
      glow.rotation.x = Math.PI / 2;
      glow.position.set(x, 1.96, z);
      add(glow);
      const cable = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, ROOM_H - 2.15, 6), M.lamp);
      cable.position.set(x, 2.15 + (ROOM_H - 2.15) / 2, z);
      add(cable);
    }
    const l = new THREE.PointLight(0xffd9a0, lampLevel(), 7, 1.6);
    l.position.set(t.cx, 1.9, t.cz);
    lampLights.push(add(l));
  }

  // ── Süsler
  function plant(x, z, s = 1) {
    const g = new THREE.Group();
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.2, 0.5, 24), M.pot);
    pot.position.y = 0.25;
    pot.castShadow = true;
    g.add(pot);
    const r = hash(`${x}${z}`);
    for (let i = 0; i < 6; i++) {
      const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22 + ((r >> i) & 3) * 0.04, 0), i % 2 ? M.leaf : M.leaf2);
      const a = i * 1.1 + (r % 7);
      leaf.position.set(Math.cos(a) * 0.14, 0.62 + i * 0.13, Math.sin(a) * 0.14);
      leaf.rotation.set(a, a * 0.7, 0);
      leaf.castShadow = true;
      g.add(leaf);
    }
    g.position.set(x, 0, z);
    g.scale.setScalar(s);
    add(g);
  }

  /** Kanepe (yerel eksende +z yönüne bakar; uzunluğu x boyunca). */
  function sofa(x, z, rot, len = 2.1) {
    const g = new THREE.Group();
    box(len, 0.34, 0.86, M.sofa, 0, 0.22, 0, g);                        // gövde
    box(len, 0.5, 0.2, M.sofa, 0, 0.62, -0.33, g);                      // sırt
    for (const s of [-1, 1]) box(0.18, 0.56, 0.86, M.sofa, s * (len / 2 - 0.09), 0.33, 0, g); // kolçaklar
    const cw = (len - 0.4) / 2;
    for (const s of [-1, 1]) {
      box(cw - 0.03, 0.13, 0.62, M.sofaCushion, s * cw / 2, 0.45, 0.08, g);          // oturak minderi
      box(cw - 0.1, 0.36, 0.12, M.sofaCushion, s * cw / 2, 0.68, -0.18, g).rotation.x = -0.18; // sırt minderi
    }
    const pillow = box(0.34, 0.3, 0.1, M.accent, -len / 2 + 0.4, 0.66, -0.06, g);   // kırlent
    pillow.rotation.set(-0.3, 0.35, 0.12);
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    add(g);
  }

  /** Tek kişilik koltuk (kanepenin küçüğü). */
  function armchair(x, z, rot) {
    const g = new THREE.Group();
    box(0.86, 0.34, 0.82, M.sofa, 0, 0.22, 0, g);
    box(0.86, 0.5, 0.2, M.sofa, 0, 0.62, -0.31, g);
    for (const s of [-1, 1]) box(0.16, 0.52, 0.82, M.sofa, s * 0.35, 0.33, 0, g);
    box(0.52, 0.13, 0.6, M.sofaCushion, 0, 0.45, 0.07, g);
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    add(g);
  }

  /** Yuvarlak sehpa: üstünde bir kupa ve iki kitap. */
  function coffeeTable(x, z) {
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.04, 32), M.wood);
    top.position.set(x, 0.42, z);
    top.castShadow = true;
    top.receiveShadow = true;
    add(top);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.16, 0.4, 16), M.metal);
    leg.position.set(x, 0.2, z);
    add(leg);
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.1, 16), M.pot);
    mug.position.set(x + 0.18, 0.49, z - 0.1);
    add(mug);
    box(0.26, 0.04, 0.2, M.book1, x - 0.1, 0.46, z + 0.1).rotation.y = 0.3;
    box(0.24, 0.035, 0.18, M.book3, x - 0.1, 0.497, z + 0.1).rotation.y = 0.15;
  }

  /** Ayaklı lamba (açık renk başlık; koyu temada parlar). */
  function floorLamp(x, z) {
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.03, 24), M.lamp);
    base.position.set(x, 0.015, z);
    add(base);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1.5, 8), M.lamp);
    pole.position.set(x, 0.78, z);
    pole.castShadow = true;
    add(pole);
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.24, 0.3, 28, 1, true), M.shade);
    shade.position.set(x, 1.6, z);
    shade.castShadow = true;
    add(shade);
  }

  /** Kuzey duvarına dayalı kitaplık: raflar ve sıra sıra kitaplar. */
  function bookshelf(x, w = 1.6, h = 2.0) {
    const d = 0.34;
    const z = R.z0 + d / 2 + 0.02;
    const g = new THREE.Group();
    for (const s of [-1, 1]) box(0.04, h, d, M.deskWood, s * (w / 2 - 0.02), h / 2, 0, g);
    box(w, h, 0.02, M.deskWood, 0, h / 2, -d / 2 + 0.01, g);   // arka pano
    const shelves = 5;
    const books = [M.book1, M.book2, M.book3, M.book4];
    const bookGeo = new THREE.BoxGeometry(1, 1, 1);
    let r = hash(`${x}|${w}`);
    for (let i = 0; i < shelves; i++) {
      const y = 0.05 + (i * (h - 0.08)) / (shelves - 1);
      box(w - 0.06, 0.03, d - 0.02, M.deskWood, 0, y, 0.01, g);
      if (i === shelves - 1) break;
      // Rafı soldan sağa kitaplarla doldur; arada bir boşluk ya da yatık kitap.
      let bx = -w / 2 + 0.07;
      while (bx < w / 2 - 0.12) {
        r = Math.imul(r ^ (r >>> 13), 1103515245) + 12345 >>> 0;
        const bw = 0.035 + (r % 5) * 0.012;
        const bh = 0.22 + ((r >>> 4) % 6) * 0.025;
        if ((r >>> 9) % 9 === 0) { bx += 0.12; continue; }
        const b = new THREE.Mesh(bookGeo, books[(r >>> 6) % books.length]);
        b.scale.set(bw, bh, 0.2 + ((r >>> 11) % 3) * 0.02);
        b.position.set(bx + bw / 2, y + 0.015 + bh / 2, 0.02);
        b.castShadow = true;
        g.add(b);
        bx += bw + 0.004;
      }
    }
    g.position.set(x, 0, z);
    add(g);
  }

  function buildRoom(tier) {
    clearRoom();
    R = tier;
    room = new THREE.Group();
    scene.add(room);
    lampLights = [];
    const w = R.x1 - R.x0, d = R.z1 - R.z0;
    const cx = (R.x0 + R.x1) / 2, cz = (R.z0 + R.z1) / 2;

    // Zemin
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), M.floor);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(cx, 0, cz);
    floor.receiveShadow = true;
    add(floor);

    // Dış duvarlar. Yalnızca içten görünür (arka yüz çizilmez): kamera hangi taraftaysa o
    // taraftaki duvar kendiliğinden kaybolur, oda her açıdan görünür kalır.
    [
      { pos: [cx, ROOM_H / 2, R.z0], rot: 0, len: w },
      { pos: [cx, ROOM_H / 2, R.z1], rot: Math.PI, len: w },
      { pos: [R.x0, ROOM_H / 2, cz], rot: Math.PI / 2, len: d },
      { pos: [R.x1, ROOM_H / 2, cz], rot: -Math.PI / 2, len: d },
    ].forEach((o) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(o.len, ROOM_H), M.wall);
      m.position.set(...o.pos);
      m.rotation.y = o.rot;
      m.receiveShadow = true;
      add(m);
    });
    // Süpürgelik: duvar dibinde ince koyu şerit (zeminle duvarı ayırır).
    onWall('n', cx, 0.045, w, 0.09, M.trim, 0.01);
    onWall('s', cx, 0.045, w, 0.09, M.trim, 0.01);
    onWall('w', cz, 0.045, d, 0.09, M.trim, 0.01);
    onWall('e', cz, 0.045, d, 0.09, M.trim, 0.01);

    // Doğu duvarında sıra sıra pencereler
    for (let z = R.z0 + 1.5; z <= R.z1 - 1.4; z += 3) {
      onWall('e', z, 1.65, 2.5, 1.9, M.windowFrame);
      for (const dz of [-0.6, 0.6]) onWall('e', z + dz, 1.65, 1.1, 1.7, M.window, 0.02);
    }

    // Batı duvarında, güneye yakın kapı (kasa + kanat + kol) ve önünde paspas.
    const doorZ = R.z1 - 1.6;
    onWall('w', doorZ, 1.1, 1.16, 2.28, M.doorFrame);
    onWall('w', doorZ, 1.06, 1.0, 2.12, M.door, 0.02);
    const handle = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 10), M.metal);
    handle.position.set(R.x0 + 0.05, 1.02, doorZ + 0.36);
    add(handle);
    rugAt(R.x0 + 0.75, doorZ, 1.0, 1.4, 0.15);
    DOOR.set(R.x0 + 0.7, 1.5, doorZ);

    // Pano kuzey duvarında, masaların karşısında.
    board.position.set(TX, 1.62, R.z0 + 0.02);

    // Çalışma alanı halısı ve masalar
    const zs = R.tables.map((t) => t.cz);
    const longest = Math.max(...R.tables.map((t) => t.len));
    rugAt(TX, (Math.min(...zs) + Math.max(...zs)) / 2, longest + 1.6, Math.max(...zs) - Math.min(...zs) + 4.0, 0.6);
    R.tables.forEach(buildTable);

    // Oturma köşesi: batı duvarına dayalı kanepe, önünde sehpa ve halı, yanında ayaklı lamba.
    const sofaZ = R.z0 + d * 0.42;
    rugAt(R.x0 + 1.35, sofaZ, 2.3, 2.9, 0.3, M.carpet);
    sofa(R.x0 + 0.47, sofaZ, Math.PI / 2);
    coffeeTable(R.x0 + 1.55, sofaZ);
    floorLamp(R.x0 + 0.35, sofaZ - 1.35);
    plant(R.x0 + 0.45, sofaZ + 1.45, 0.8);

    // Kitaplık (büyük odada iki tane) ve okuma koltuğu.
    bookshelf(R.x0 + 1.5);
    if (R.seats > 6) {
      armchair(R.x0 + 1.0, R.z0 + 1.35, Math.PI * 0.8);
      floorLamp(R.x0 + 0.35, R.z0 + 0.45);
    }
    if (R.seats > 12) {
      bookshelf(R.x1 - 1.8);
      plant(R.x1 - 0.45, (R.z0 + R.z1) / 2 - 1.5, 0.9);
    }

    // Köşelerde bitkiler
    plant(R.x1 - 0.45, R.z0 + 0.45, R.seats > 12 ? 1.1 : 0.9);
    plant(R.x1 - 0.45, R.z1 - 0.45, 1.0);
    plant(R.x0 + 0.45, R.z1 - 0.45, 0.9);

    // Güneş ve gölge alanı odayı kaplasın.
    const half = Math.max(w, d) / 2 + 1.5;
    sun.position.set(cx - 7, 16, cz + 9);
    sun.target.position.set(cx, 0, cz);
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half });
    sun.shadow.camera.updateProjectionMatrix();

    // Kamera: oda ne kadar büyükse o kadar uzaktan bakar; kaydırma sınırı odanın kendisi.
    const k = Math.max(0.62, w / 13, d / 15.6);
    CAM_HOME.target.set(cx + 0.3, 0, cz + 0.5 * k);
    CAM_HOME.pos.copy(CAM_HOME.target).add(v3(1.8, 15.5, 14.9).multiplyScalar(k));
    controls.maxDistance = Math.max(18, 30 * k);

    // Bu boyda olmayan koltuklar gizlenir.
    slots.forEach((s, i) => { s.g.visible = i < R.seats; });
  }

  // ── Ortak geometriler (her kişi aynılarını kullanır)
  const G = {
    head: new THREE.SphereGeometry(0.13, 24, 18),
    hair: new THREE.SphereGeometry(0.137, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.56),
    torso: new THREE.CapsuleGeometry(0.17, 0.24, 6, 16),
    shoe: new THREE.BoxGeometry(0.1, 0.07, 0.2),
    seat: new THREE.BoxGeometry(0.48, 0.07, 0.46),
    back: new THREE.BoxGeometry(0.46, 0.5, 0.06),
    pole: new THREE.CylinderGeometry(0.025, 0.025, 0.36, 10),
    spoke: new THREE.BoxGeometry(0.3, 0.03, 0.05),
    lapBase: new THREE.BoxGeometry(0.34, 0.016, 0.23),
    lapLid: new THREE.BoxGeometry(0.34, 0.22, 0.01),
    screen: new THREE.PlaneGeometry(0.31, 0.19),
    logo: new THREE.CircleGeometry(0.025, 20),
    seatRing: new THREE.RingGeometry(0.42, 0.5, 48),
    pop: new THREE.TorusGeometry(0.2, 0.012, 8, 40),
    plane: (() => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([
        0, 0, 0.17, -0.12, 0.012, -0.09, 0, 0, -0.06,
        0, 0, 0.17, 0, 0, -0.06, 0.12, 0.012, -0.09,
        0, 0, 0.17, 0, -0.04, -0.075, 0, 0, -0.06,
      ], 3));
      g.computeVertexNormals();
      return g;
    })(),
    bit: new THREE.SphereGeometry(0.022, 10, 8),
    box: new THREE.BoxGeometry(0.15, 0.12, 0.15),
    boxBand: new THREE.BoxGeometry(0.155, 0.125, 0.04),
    cup: new THREE.CylinderGeometry(0.05, 0.05, 0.035, 18),
  };

  // Kişi pozu (yerel eksen: kişi +z yönüne, masaya bakar; koltuğun ortası orijin)
  const POSE = {
    thighs: [[v3(-0.1, 0.53, -0.02), v3(-0.1, 0.53, 0.36)], [v3(0.1, 0.53, -0.02), v3(0.1, 0.53, 0.36)]],
    shins: [[v3(-0.1, 0.53, 0.36), v3(-0.1, 0.09, 0.4)], [v3(0.1, 0.53, 0.36), v3(0.1, 0.09, 0.4)]],
    upper: [[v3(-0.21, 1.02, -0.02), v3(-0.25, 0.83, 0.2)], [v3(0.21, 1.02, -0.02), v3(0.25, 0.83, 0.2)]],
    fore: [[v3(-0.25, 0.83, 0.2), v3(-0.13, TOP + 0.035, 0.5)], [v3(0.25, 0.83, 0.2), v3(0.13, TOP + 0.035, 0.5)]],
  };
  const limbGeos = {};
  for (const [k, pairs] of Object.entries(POSE)) {
    limbGeos[k] = pairs.map(([a, b]) => {
      const m = limb(a, b, k === 'thighs' || k === 'shins' ? 0.065 : 0.05, null);
      return { geo: m.geometry, pos: m.position.clone(), quat: m.quaternion.clone() };
    });
  }
  const HEAD_Y = 1.26;
  const LAPTOP_Z = SEAT_GAP + 0.3;

  // ── Koltuklar
  const slots = SEATS.map((seat) => {
    const g = new THREE.Group();
    g.position.set(seat.x, 0, seat.z);
    g.rotation.y = seat.rot;
    g.userData.slot = seat.n - 1;
    scene.add(g);

    const chair = new THREE.Group();
    const cushionMat = M.cushion.clone();
    const seatM = new THREE.Mesh(G.seat, cushionMat);
    seatM.position.y = 0.45;
    const back = new THREE.Mesh(G.back, M.chair);
    back.position.set(0, 0.84, -0.25);
    back.rotation.x = -0.1;
    const pole = new THREE.Mesh(G.pole, M.metal);
    pole.position.y = 0.24;
    chair.add(seatM, back, pole);
    for (let i = 0; i < 5; i++) {
      const s = new THREE.Mesh(G.spoke, M.metal);
      s.rotation.y = (i / 5) * Math.PI * 2;
      s.position.set(Math.cos(-s.rotation.y) * 0.13, 0.04, Math.sin(-s.rotation.y) * 0.13);
      chair.add(s);
    }
    chair.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.userData.slot = seat.n - 1; } });
    g.add(chair);

    const ringMat = M.ring.clone();
    ringMat.opacity = 0;
    const ring = new THREE.Mesh(G.seatRing, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.012;
    g.add(ring);

    // Dizüstü bilgisayar: çevrimiçiyken açık ve ekranı yanar, çevrimdışıyken kapalı durur.
    const laptop = new THREE.Group();
    laptop.position.set(0, TOP, LAPTOP_Z);
    const base = new THREE.Mesh(G.lapBase, M.laptop);
    base.position.y = 0.008;
    base.castShadow = true;
    const hinge = new THREE.Group();
    hinge.position.set(0, 0.016, 0.115);
    const lid = new THREE.Mesh(G.lapLid, M.laptop);
    lid.position.y = 0.11;
    lid.castShadow = true;
    const screenMat = new THREE.MeshBasicMaterial({ color: 0x111322, toneMapped: false });
    const screen = new THREE.Mesh(G.screen, screenMat);
    screen.position.set(0, 0.11, -0.0056);
    screen.rotation.y = Math.PI;
    const logoMat = new THREE.MeshBasicMaterial({ color: 0x777777, toneMapped: false });
    const logo = new THREE.Mesh(G.logo, logoMat);
    logo.position.set(0, 0.12, 0.0056);
    hinge.add(lid, screen, logo);
    laptop.add(base, hinge);
    laptop.visible = false;
    laptop.traverse((o) => { if (o.isMesh) o.userData.slot = seat.n - 1; });
    g.add(laptop);

    const label = document.createElement('div');
    label.className = 'ol';
    label.hidden = true;
    labelsEl.appendChild(label);

    return {
      seat, g, chair, cushionMat, ring, ringMat, laptop, hinge, screenMat, logoMat,
      lidOpen: 0, lidTarget: 0, person: null, head: null, torso: null,
      occ: null, sig: null, label, bubbles: null, statusEl: null,
      typingUntil: 0, flash: 0, lookAt: null, lookUntil: 0, phase: (seat.n * 1.7) % 6,
    };
  });

  // ── Tema
  let pal = null;
  function applyPalette() {
    const cs = getComputedStyle(document.documentElement);
    const css = (n, d) => cs.getPropertyValue(n).trim() || d;
    const bg = new THREE.Color(css('--bg', '#f4f5fa'));
    const hsl = {};
    bg.getHSL(hsl);
    const dark = hsl.l < 0.3;
    pal = {
      dark,
      accent: new THREE.Color(css('--accent', '#5b55f6')),
      accent2: new THREE.Color(css('--accent-2', '#22c5e0')),
      success: new THREE.Color(css('--success', '#16a35f')),
      danger: new THREE.Color(css('--danger', '#e0424a')),
      text: css('--text', '#171a2b'),
      muted: css('--muted', '#6b7088'),
      accentCss: css('--accent', '#5b55f6'),
    };
    scene.background = new THREE.Color(dark ? 0x0d0e10 : 0xecebe7);
    scene.fog = new THREE.Fog(scene.background, 34, 64);
    M.floor.color.set(dark ? 0x2a2622 : 0xcfb491);
    M.wall.color.set(dark ? 0x22232a : 0xf4f1ea);
    M.wood.color.set(dark ? 0x9c7a56 : 0xe2c7a0);
    M.rug.color.copy(pal.accent).lerp(new THREE.Color(dark ? 0x1a1b20 : 0xf4f2ee), dark ? 0.84 : 0.86);
    M.carpet.color.set(dark ? 0x2a2b33 : 0xd9d6cf);
    M.deskWood.color.set(dark ? 0x6e5440 : 0xb58f68);
    M.door.color.set(dark ? 0x5a4636 : 0xa98462);
    M.doorFrame.color.set(dark ? 0x3a3a44 : 0xe8e4dc);
    M.sofa.color.set(dark ? 0x3c4152 : 0x8e9bb0);
    M.sofaCushion.color.set(dark ? 0x4a5064 : 0xa9b4c6);
    M.shade.emissiveIntensity = dark ? 0.9 : 0.15;
    M.trim.color.set(dark ? 0x101114 : 0x8a857c);
    M.accent.color.copy(pal.accent);
    M.window.color.set(dark ? 0x1d2f55 : 0xd8ecff);
    M.windowFrame.color.set(dark ? 0x2c3050 : 0xffffff);
    M.lampGlow.color.set(dark ? 0xffe2b0 : 0xfff6e6);
    hemi.intensity = dark ? 0.95 : 1.45;
    hemi.color.set(dark ? 0x9aa0d8 : 0xffffff);
    hemi.groundColor.set(dark ? 0x2a2420 : 0x8a8577);
    sun.intensity = dark ? 0.85 : 1.9;
    lampLights.forEach((l) => { l.intensity = lampLevel(); });
    renderer.toneMappingExposure = dark ? 1.05 : 1;
    for (const s of slots) s.logoMat.color.copy(pal.accent);
    tubes.forEach((t) => t.recolor());
    boardSig = '';
  }
  const themeObs = new MutationObserver(applyPalette);
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode'] });
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  mql.addEventListener?.('change', applyPalette);

  // ── Kişiler
  function buildPerson(fp) {
    const h = hash(fp);
    const shirt = new THREE.Color().setHSL((h % 360) / 360, 0.55, 0.55);
    const shirtMat = new THREE.MeshStandardMaterial({ color: shirt, roughness: 0.8 });
    const skinMat = new THREE.MeshStandardMaterial({ color: SKINS[(h >>> 9) % SKINS.length], roughness: 0.7 });
    const hairMat = new THREE.MeshStandardMaterial({ color: HAIRS[(h >>> 13) % HAIRS.length], roughness: 0.9 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: PANTS[(h >>> 17) % PANTS.length], roughness: 0.85 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x1d1e24, roughness: 0.6 });

    const p = new THREE.Group();
    const mk = (geo, mat, pos, quat) => {
      const m = new THREE.Mesh(geo, mat);
      if (pos) m.position.copy(pos);
      if (quat) m.quaternion.copy(quat);
      m.castShadow = true;
      p.add(m);
      return m;
    };
    for (const l of limbGeos.thighs) mk(l.geo, pantsMat, l.pos, l.quat);
    for (const l of limbGeos.shins) mk(l.geo, pantsMat, l.pos, l.quat);
    for (const x of [-0.1, 0.1]) mk(G.shoe, shoeMat, v3(x, 0.035, 0.45));
    const torso = mk(G.torso, shirtMat, v3(0, 0.86, -0.02));
    torso.rotation.x = 0.1;
    for (const l of limbGeos.upper) mk(l.geo, shirtMat, l.pos, l.quat);
    for (const l of limbGeos.fore) mk(l.geo, skinMat, l.pos, l.quat);
    const head = new THREE.Group();
    head.position.set(0, HEAD_Y, 0.03);
    const skull = new THREE.Mesh(G.head, skinMat);
    skull.castShadow = true;
    const hair = new THREE.Mesh(G.hair, hairMat);
    hair.rotation.x = -0.2;
    hair.position.set(0, 0.014, -0.01);
    hair.castShadow = true;
    head.add(skull, hair);
    // Kulaklık: "Odakta" durumunda görünür.
    const phones = new THREE.Group();
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.014, 8, 24, Math.PI), M.headset);
    band.position.y = 0.02;
    band.rotation.z = 0;
    const cupL = new THREE.Mesh(G.cup, M.headset);
    const cupR = new THREE.Mesh(G.cup, M.headset);
    cupL.rotation.z = Math.PI / 2;
    cupR.rotation.z = Math.PI / 2;
    cupL.position.set(-0.145, 0.0, 0);
    cupR.position.set(0.145, 0.0, 0);
    phones.add(band, cupL, cupR);
    phones.visible = false;
    head.add(phones);
    p.add(head);
    p.traverse((o) => { if (o.isMesh) o.userData.person = true; });
    return { group: p, head, torso, phones, mats: [shirtMat, skinMat, hairMat, pantsMat, shoeMat] };
  }

  function disposePerson(s) {
    if (!s.person) return;
    s.g.remove(s.person.group);
    s.person.mats.forEach((m) => m.dispose());
    // Kişiye özel oluşturulan geometriler (ör. kulaklık bandı) de bırakılır; ortak olanlar (G) kalır.
    const shared = new Set(Object.values(G));
    s.person.group.traverse((o) => { if (o.geometry && !shared.has(o.geometry)) o.geometry.dispose(); });
    s.person = null;
  }

  function renderLabel(s) {
    const o = s.occ;
    const el = s.label;
    if (!o) {
      el.className = 'ol empty';
      el.innerHTML = `<div class="ol-tag"><span class="ol-name">${escapeHtml(s.seat.name)} · boş</span></div>`;
      el.dataset.officePeer = '';
      s.bubbles = null; s.statusEl = null;
      return;
    }
    el.className = `ol${o.online ? '' : ' offline'}${o.me ? ' me' : ''}${o.auto ? ' auto' : ''}${o.status ? ` st-${o.status}` : ''}`;
    el.dataset.officePeer = o.online && !o.me ? o.fp : '';
    el.innerHTML = `
      <div class="ol-bubbles"></div>
      <div class="ol-tag" title="${o.me ? 'Siz' : o.online ? 'Sohbet açmak için tıklayın · dosya bırakabilirsiniz' : 'Çevrimdışı'}">
        <span class="avatar xs" style="background:${o.faceBg}">${o.faceHtml}</span>
        <span class="ol-name"></span>${o.online && STATUS_ICON[o.status] ? `<span class="ol-st" title="${STATUS_LABEL[o.status]}">${STATUS_ICON[o.status]}</span>` : ''}
      </div>
      <div class="ol-status"></div>`;
    el.querySelector('.ol-name').textContent = o.me ? `${o.name} (siz)` : o.name;
    s.bubbles = el.querySelector('.ol-bubbles');
    s.statusEl = el.querySelector('.ol-status');
    s.statusText = null;
  }

  let people = new Map();   // parmak izi → koltuk indeksi
  let overflow = [];
  let pickMode = false;

  /**
   * Masadakileri günceller.
   * @param {{fp:string,name:string,seat:number,online:boolean,me:boolean,faceHtml:string,faceBg:string}[]} list
   * @returns {{ placed: Map<string, number>, overflow: object[] }}
   */
  function setPeople(list) {
    const valid = (n) => Number.isInteger(n) && n >= 1 && n <= SEATS.length;
    // Oda boyu: listedeki herkese (çevrimdışı ama koltuğu bilinenler dahil) yer olsun ve
    // seçilmiş en büyük koltuk numarası odada bulunsun. Boy değişirse oda baştan kurulur.
    const need = list.reduce((m, p) => Math.max(m, valid(p.seat) ? p.seat : 0), list.length);
    const tier = tierFor(need);
    if (tier !== R) {
      buildRoom(tier);
      resetCamera(1.2);
    }
    const cap = R.seats;
    // Her bilgisayarda aynı sonuç çıksın: çevrimiçi olan önce, sonra parmak izi sırası.
    const order = [...list].sort((a, b) => (b.online - a.online) || (a.fp < b.fp ? -1 : a.fp > b.fp ? 1 : 0));
    const at = new Array(SEATS.length).fill(null);
    const rest = [];
    for (const p of order) {
      if (valid(p.seat) && !at[p.seat - 1]) at[p.seat - 1] = { ...p, auto: false };
      else if (p.online) rest.push(p);
    }
    // Koltuk seçmemiş (ya da koltuğu dolu) çevrimiçi kişiler boş koltuklara oturtulur.
    overflow = [];
    for (const p of rest) {
      const free = at.findIndex((x, i) => !x && i < cap);
      if (free < 0) overflow.push(p);
      else at[free] = { ...p, auto: true };
    }
    people = new Map();
    at.forEach((o, i) => {
      const s = slots[i];
      if (o) people.set(o.fp, i);
      const sig = o ? JSON.stringify([o.fp, o.name, o.online, o.me, o.auto, o.faceHtml.length, o.faceBg, o.status || '']) : '';
      if (sig === s.sig) { s.occ = o; return; }
      const samePerson = s.occ && o && s.occ.fp === o.fp && s.occ.online === o.online;
      s.sig = sig;
      s.occ = o;
      if (!samePerson) {
        disposePerson(s);
        if (o?.online) {
          s.person = buildPerson(o.fp);
          s.person.group.traverse((m) => { m.userData.slot = i; });
          s.g.add(s.person.group);
          s.person.group.scale.setScalar(0.01);
          s.grow = 0;
        }
      }
      s.laptop.visible = !!o;
      const away = o?.online && o.status === 'away';
      s.lidTarget = o?.online ? (away ? 0.35 : 1) : 0;
      if (s.person) {
        // Dışarıdaysa koltuk boş görünür; odaktaysa kulaklık takılı.
        s.person.group.visible = !away;
        s.person.phones.visible = o.status === 'focus';
      }
      if (!o) s.lidOpen = 0;
      s.cushionMat.color.set(o?.me ? pal.accent : 0x4a4e66);
      renderLabel(s);
    });
    updateBoard();
    return { placed: new Map(people), overflow };
  }

  // ── Konumlar
  const _v = new THREE.Vector3();
  function headPos(fp, out = new THREE.Vector3()) {
    const i = people.get(fp);
    if (i == null || !slots[i].occ?.online) return out.copy(DOOR);
    return slots[i].g.localToWorld(out.set(0, HEAD_Y + 0.05, 0.08));
  }
  function deskPos(fp, out = new THREE.Vector3()) {
    const i = people.get(fp);
    if (i == null) return out.copy(DOOR);
    return slots[i].g.localToWorld(out.set(0, TOP + 0.14, LAPTOP_Z - 0.02));
  }
  const slotOf = (fp) => { const i = people.get(fp); return i == null ? null : slots[i]; };

  // ── Efektler
  const fx = new Set();
  function addFx(update, dispose) { fx.add({ update, dispose }); }

  function pop(pos, color, scale = 1) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false });
    const m = new THREE.Mesh(G.pop, mat);
    m.position.copy(pos);
    m.rotation.x = Math.PI / 2;
    scene.add(m);
    let t = 0;
    addFx((dt) => {
      t += dt / 0.7;
      m.scale.setScalar(scale * (1 + ease(clamp01(t)) * 2.4));
      mat.opacity = 0.9 * (1 - clamp01(t));
      return t < 1;
    }, () => { scene.remove(m); mat.dispose(); });
  }

  function bubble(fp, html, kind = '') {
    const s = slotOf(fp);
    if (!s?.bubbles) return;
    const b = document.createElement('div');
    b.className = `ol-bubble ${kind}`;
    b.innerHTML = html;
    s.bubbles.appendChild(b);
    while (s.bubbles.children.length > 3) s.bubbles.firstElementChild.remove();
    setTimeout(() => { b.classList.add('out'); setTimeout(() => b.remove(), 300); }, 3200);
  }

  function look(fromFp, toFp) {
    const s = slotOf(fromFp);
    if (!s?.person) return;
    s.lookAt = headPos(toFp);
    s.lookUntil = performance.now() + 2600;
  }

  /** Kâğıt uçak: mesaj bir kişiden diğerine uçar. */
  function flyPlane(fromFp, toFp, delay = 0, onArrive) {
    const a = headPos(fromFp);
    const b = headPos(toFp);
    const mid = a.clone().lerp(b, 0.5);
    mid.y += 0.7 + a.distanceTo(b) * 0.22;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const m = new THREE.Mesh(G.plane, M.paper);
    m.castShadow = true;
    m.visible = false;
    scene.add(m);
    const dur = 1.2 + a.distanceTo(b) * 0.1;
    let t = -delay;
    let trailT = 0;
    const p = new THREE.Vector3();
    const q = new THREE.Vector3();
    addFx((dt) => {
      t += dt;
      if (t < 0) return true;
      m.visible = true;
      const k = ease(clamp01(t / dur));
      curve.getPoint(k, p);
      curve.getPoint(Math.min(1, k + 0.02), q);
      m.position.copy(p);
      if (k < 0.995) m.lookAt(q);
      m.rotateZ(Math.sin(k * Math.PI) * 0.5);
      trailT += dt;
      if (trailT > 0.035 && k < 0.97) { trailT = 0; trail(p); }
      if (t >= dur) { onArrive?.(); return false; }
      return true;
    }, () => scene.remove(m));
  }

  function trail(pos) {
    const mat = new THREE.MeshBasicMaterial({ color: pal.accent, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
    const m = new THREE.Mesh(G.bit, mat);
    m.position.copy(pos);
    m.scale.setScalar(0.7);
    scene.add(m);
    let t = 0;
    addFx((dt) => {
      t += dt / 0.6;
      mat.opacity = 0.55 * (1 - t);
      m.scale.setScalar(0.7 * (1 - t * 0.6));
      return t < 1;
    }, () => { scene.remove(m); mat.dispose(); });
  }

  /**
   * Mesaj: gönderenden her alıcıya bir kâğıt uçak.
   * @param {string} from  gönderenin parmak izi
   * @param {string[]} to  alıcıların parmak izleri
   * @param {string} [label]  balonda görünecek kısa yazı
   */
  function message(from, to, label = 'Mesaj') {
    look(from, to[0]);
    const sp = slotOf(from);
    if (sp) sp.flash = 1;
    to.forEach((fp, i) => flyPlane(from, fp, i * 0.12, () => {
      pop(headPos(fp), pal.accent);
      bubble(fp, `💬 ${escapeHtml(label)}`);
      look(fp, from);
    }));
  }

  /** "Yazıyor…" göstergesi. */
  function typing(fp) {
    const s = slotOf(fp);
    if (s) s.typingUntil = performance.now() + 6000;
  }

  // ── Dosya aktarımları: iki masa arasında akan veri yayı ve ilerleyen paket
  const tubes = new Map();
  const stripeTex = canvasTexture(64, 8, (x, w, h) => {
    x.fillStyle = 'rgba(255,255,255,0.15)';
    x.fillRect(0, 0, w, h);
    x.fillStyle = 'rgba(255,255,255,1)';
    x.fillRect(0, 0, w * 0.45, h);
  });
  stripeTex.wrapS = stripeTex.wrapT = THREE.RepeatWrapping;

  // Uçan kâğıt: başlık şeridi ve satırları olan bir sayfa.
  const docTex = canvasTexture(96, 128, (x, w, h) => {
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, w, h);
    x.fillStyle = '#7c6cff';
    x.fillRect(10, 12, w * 0.55, 9);
    x.fillStyle = '#c9cde0';
    for (let y = 32; y < h - 12; y += 11) x.fillRect(10, y, (w - 20) * (y % 3 ? 1 : 0.7), 4);
  });
  const sheetGeo = new THREE.BoxGeometry(0.15, 0.003, 0.2);
  const pileMat = new THREE.MeshStandardMaterial({ map: docTex, roughness: 0.75 });

  /** Kâğıt yaprakları (en üstte biraz dağınık). */
  function makeSheets(n, mat) {
    const g = new THREE.Group();
    for (let i = 0; i < n; i++) {
      const s = new THREE.Mesh(sheetGeo, mat);
      s.position.set((Math.random() - 0.5) * 0.02, i * 0.006, (Math.random() - 0.5) * 0.02);
      s.rotation.y = (Math.random() - 0.5) * 0.4;
      s.castShadow = true;
      s.userData.ph = Math.random() * Math.PI * 2;
      g.add(s);
    }
    return g;
  }

  // Varan kâğıtlar alıcının masasına, dizüstünün yanına iner; bir süre durup kaybolur.
  const piles = new Map();
  function landPile(fp, from, count) {
    const i = people.get(fp);
    if (i == null) return;
    piles.get(fp)?.kill();
    const slot = slots[i].g;
    const grp = makeSheets(count, pileMat);
    grp.rotation.y = slot.rotation.y + (Math.random() - 0.5) * 0.5;
    const end = slot.localToWorld(new THREE.Vector3(0.36, TOP + 0.003, LAPTOP_Z - 0.06));
    grp.position.copy(from);
    scene.add(grp);
    const flips = grp.children.map((s, k) => ({ s, y: k * 0.0035, rx: (Math.random() - 0.5) * 1.6, rz: (Math.random() - 0.5) * 1.6 }));
    let t = 0;
    let alive = true;
    const handle = { kill() { alive = false; } };
    piles.set(fp, handle);
    const STAY = 14;
    addFx((dt) => {
      if (!alive) return false;
      t += dt;
      if (t < 0.7) {
        const k = ease(t / 0.7);
        grp.position.lerpVectors(from, end, k);
        grp.position.y += Math.sin(k * Math.PI) * 0.12;
        for (const f of flips) {
          f.s.rotation.x = f.rx * (1 - k);
          f.s.rotation.z = f.rz * (1 - k);
          f.s.position.y = f.y * k + (1 - k) * f.y * 6;
        }
      } else if (t > STAY) {
        const s = 1 - (t - STAY) / 0.6;
        if (s <= 0) return false;
        grp.scale.setScalar(s);
      }
      return true;
    }, () => { scene.remove(grp); if (piles.get(fp) === handle) piles.delete(fp); });
  }

  function makeTube(t) {
    const a = deskPos(t.from);
    const b = deskPos(t.to);
    const mid = a.clone().lerp(b, 0.5);
    mid.y += 0.55 + a.distanceTo(b) * 0.16;
    const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
    const len = curve.getLength();
    const map = stripeTex.clone();
    map.needsUpdate = true;
    map.repeat.set(Math.max(4, Math.round(len * 6)), 1);
    const tubeMat = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 80, 0.013, 8), tubeMat);
    scene.add(tube);

    // Dosyalar kâğıt yaprakları olarak uçar: dosya sayısına göre 1–4 yaprak.
    const boxMat = new THREE.MeshStandardMaterial({ map: docTex, roughness: 0.7, emissiveIntensity: 0.12 });
    const pkg = makeSheets(Math.min(4, Math.max(1, Math.ceil(Math.log2((t.files || 1) + 1)))), boxMat);
    const size = Math.min(1.6, 0.95 + Math.log10(Math.max(1, t.total)) / 16);
    pkg.scale.setScalar(size);
    scene.add(pkg);

    const bitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, toneMapped: false });
    const bits = Array.from({ length: 4 }, () => { const m = new THREE.Mesh(G.bit, bitMat); scene.add(m); return m; });

    const o = {
      id: t.id, t, curve, tube, tubeMat, map, pkg, boxMat, bits, bitMat,
      shown: 0, flow: 0, ending: null, endT: 0, alive: true,
      recolor() {
        const c = o.ending === 'bad' ? pal.danger : o.ending === 'good' ? pal.success : pal.accent;
        tubeMat.color.copy(c);
        boxMat.emissive.copy(c);
        bitMat.color.copy(o.ending ? c : pal.accent2);
      },
      dispose() {
        scene.remove(tube, pkg, ...bits);
        tube.geometry.dispose();
        [tubeMat, boxMat, bitMat, map].forEach((x) => x.dispose());
      },
    };
    o.recolor();
    return o;
  }

  const ENDED = { done: 'good', failed: 'bad', declined: 'bad', cancelled: 'bad' };

  /**
   * Aktarımları eşitler.
   * @param {{id:string,from:string,to:string,status:string,done:number,total:number,speed:number,title:string}[]} list
   */
  function syncTransfers(list) {
    const seen = new Set();
    for (const t of list) {
      seen.add(t.id);
      let o = tubes.get(t.id);
      const end = ENDED[t.status];
      if (!o) {
        if (end) continue; // eski, bitmiş aktarım: çizilmez
        o = makeTube(t);
        tubes.set(t.id, o);
        look(t.from, t.to);
        const s = slotOf(t.from);
        if (s) s.flash = 1;
      }
      o.t = t;
      if (end && !o.ending) {
        o.ending = end;
        o.endT = 0;
        o.recolor();
        if (end === 'good') {
          o.arrived = false;
        } else {
          bubble(t.from, t.status === 'declined' ? '✕ Reddedildi' : t.status === 'cancelled' ? '✕ İptal' : '⚠ Başarısız', 'bad');
        }
      }
    }
    // Listeden çıkan (silinen) aktarımlar sessizce kaybolur.
    for (const [id, o] of tubes) {
      if (!seen.has(id) && !o.ending) { o.ending = 'bad'; o.endT = 0.6; o.recolor(); }
    }
  }

  const _p = new THREE.Vector3();
  const _q = new THREE.Vector3();
  function updateTubes(dt, now) {
    for (const [id, o] of tubes) {
      const t = o.t;
      const frac = t.total > 0 ? clamp01(t.done / t.total) : 0;
      const target = o.ending === 'good' ? 1 : frac;
      o.shown += (target - o.shown) * Math.min(1, dt * (o.ending === 'good' ? 4 : 2.5));
      const active = t.status === 'active' && !o.ending;
      // Veri akışı: hızlı aktarımda şeritler de hızlı akar.
      const speed = active ? 0.6 + Math.min(3, Math.log10(Math.max(1, t.speed)) / 3) : t.status === 'waiting' ? 0.08 : 0;
      o.map.offset.x -= dt * speed;
      o.flow = (o.flow + dt * speed * 0.5) % 1;

      o.curve.getPoint(o.shown, _p);
      o.pkg.position.copy(_p);
      const bob = t.status === 'waiting' && !o.ending ? Math.sin(now / 250) * 0.03 : 0;
      o.pkg.position.y += 0.06 + bob;
      // Kâğıtlar uçuş yönüne bakar ve kanat çırpar gibi dalgalanır.
      o.curve.getTangent(Math.min(0.999, Math.max(0.001, o.shown)), _q);
      o.pkg.rotation.y = Math.atan2(_q.x, _q.z);
      o.pkg.rotation.x = -_q.y * 0.6;
      const flap = active ? 0.45 : 0.12;
      o.pkg.children.forEach((s, i) => {
        const ph = s.userData.ph;
        s.rotation.z = Math.sin(now / 140 + ph) * flap;
        s.rotation.x = Math.cos(now / 190 + ph + i) * flap * 0.5;
        s.position.y = i * 0.006 + Math.sin(now / 160 + ph) * 0.012 * (active ? 1 : 0.3);
      });

      o.bits.forEach((b, i) => {
        const k = (o.flow + i / o.bits.length) % 1;
        b.visible = active && o.shown > 0.03;
        if (b.visible) { o.curve.getPoint(k * o.shown, _p); b.position.copy(_p); }
      });

      if (o.ending) {
        if (o.ending === 'good' && !o.arrived && o.shown > 0.97) {
          o.arrived = true;
          landPile(t.to, o.pkg.position.clone(), o.pkg.children.length);
          o.pkg.visible = false;
          pop(deskPos(t.to), pal.success, 1.2);
          bubble(t.to, `📎 ${escapeHtml(shorten(t.title, 26))}`, 'good');
          look(t.to, t.from);
        }
        if (o.ending === 'bad' || o.arrived) {
          o.endT += dt;
          const f = clamp01(o.endT / 1.4);
          o.tubeMat.opacity = 0.55 * (1 - f);
          o.pkg.scale.setScalar(Math.max(0.001, o.pkg.scale.x * (1 - dt * 2.5)));
          if (o.ending === 'bad') o.pkg.position.y -= f * 0.2;
          if (f >= 1) { o.dispose(); tubes.delete(id); }
        }
      }
    }
  }

  function transferStatus(s) {
    const fp = s.occ?.fp;
    if (!fp) return '';
    for (const o of tubes.values()) {
      if (o.ending) continue;
      const t = o.t;
      if (t.from !== fp && t.to !== fp) continue;
      const pct = t.total > 0 ? Math.floor((t.done / t.total) * 100) : 0;
      const verb = t.from === fp ? 'gönderiyor' : 'alıyor';
      if (t.status === 'waiting') return `<span class="os-file">⏳ ${t.from === fp ? 'onay bekliyor' : 'dosya geliyor'}</span>`;
      if (t.status === 'paused') return `<span class="os-file">⏸ duraklatıldı · %${pct}</span>`;
      return `<span class="os-file">${t.from === fp ? '↑' : '↓'} ${verb} · %${pct}</span>`;
    }
    return '';
  }

  // ── Pano
  function updateBoard() {
    if (!pal) return;
    const online = slots.filter((s) => s.occ?.online).length + overflow.length;
    const moving = [...tubes.values()].filter((o) => !o.ending).length;
    const clock = new Date().toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
    const sig = [online, moving, clock, pal.accentCss, pal.dark].join('|');
    if (sig === boardSig) return;
    boardSig = sig;
    const x = boardCanvas.getContext('2d');
    const w = boardCanvas.width, h = boardCanvas.height;
    x.fillStyle = pal.dark ? '#151729' : '#ffffff';
    x.fillRect(0, 0, w, h);
    x.strokeStyle = pal.dark ? '#2b2e4c' : '#d9dbe6';
    x.lineWidth = 14;
    x.strokeRect(7, 7, w - 14, h - 14);
    x.fillStyle = pal.accentCss;
    x.fillRect(60, 70, 14, 64);
    x.font = '700 58px "Segoe UI", system-ui, sans-serif';
    x.fillStyle = pal.dark ? '#eceefa' : '#171a2b';
    x.textBaseline = 'middle';
    x.fillText('Nearby', 96, 104);
    x.font = '500 44px "Segoe UI", system-ui, sans-serif';
    x.fillStyle = pal.dark ? '#9196b5' : '#6b7088';
    x.textAlign = 'right';
    x.fillText(clock, w - 64, 104);
    x.textAlign = 'left';
    const line = (y, dot, text) => {
      x.fillStyle = dot;
      x.beginPath(); x.arc(84, y, 12, 0, Math.PI * 2); x.fill();
      x.fillStyle = pal.dark ? '#eceefa' : '#171a2b';
      x.font = '500 48px "Segoe UI", system-ui, sans-serif';
      x.fillText(text, 116, y);
    };
    // Pano bir tuval dokusu; DOM çevirisi buraya ulaşmaz.
    line(240, '#16a35f', t(`Burada ${online} kişi çevrimiçi`));
    line(340, moving ? pal.accentCss : '#b5b8c8', t(moving ? `${moving} dosya aktarımı sürüyor` : 'Şu an aktarım yok'));
    boardTex.needsUpdate = true;
  }

  // ── Seçim (tıklama / üzerine gelme / dosya bırakma)
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function slotAt(clientX, clientY) {
    const r = renderer.domElement.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return null;
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(slots.map((s) => s.g), true);
    for (const h of hits) {
      let o = h.object;
      let shown = true;
      for (let p = o; p; p = p.parent) if (!p.visible) shown = false;
      if (!shown) continue;
      while (o && o.userData.slot == null) o = o.parent;
      if (o) return slots[o.userData.slot];
    }
    return null;
  }
  /** Ekrandaki noktada (çevrimiçi, kendisi olmayan) kim var? Etiketler de sayılır. */
  function fpAt(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY)?.closest?.('[data-office-peer]');
    if (el?.dataset.officePeer) return el.dataset.officePeer;
    const s = slotAt(clientX, clientY);
    return s?.occ?.online && !s.occ.me ? s.occ.fp : null;
  }
  let dropFp = null;
  function setDropTarget(fp) {
    dropFp = fp || null;
    slots.forEach((s) => s.label.classList.toggle('drop', !!dropFp && s.occ?.fp === dropFp));
  }

  // Koltuk seçme modunda bir koltuğa tıklama: boş/kendi/çevrimdışı → oraya otur;
  // başkası oturuyorsa → ondan koltuğu iste (kabul ederse biz otururuz).
  const seatClick = (s) => {
    if (pickMode) {
      if (!s.occ || s.occ.me || !s.occ.online) hooks.onSeat?.(s.seat.n);
      else hooks.onSeatRequest?.(s.occ.fp, s.seat.n, s.occ.name);
      return;
    }
    if (s.occ?.online && !s.occ.me) hooks.onPerson?.(s.occ.fp);
  };
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
    down = null;
    const s = slotAt(e.clientX, e.clientY);
    if (s) seatClick(s);
  });
  let hoverSlot = null;
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    const s = slotAt(e.clientX, e.clientY);
    hoverSlot = s;
    // Pick modunda her koltuk tıklanabilir (başkasınınki → istek); normalde yalnızca kişiler.
    const clickable = s && (pickMode || (s.occ?.online && !s.occ.me));
    renderer.domElement.style.cursor = clickable ? 'pointer' : '';
    slots.forEach((x) => x.label.classList.toggle('hover', x === s && !!clickable));
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    hoverSlot = null;
    slots.forEach((x) => x.label.classList.remove('hover'));
  });
  labelsEl.addEventListener('click', (e) => {
    const el = e.target.closest('.ol');
    const s = slots.find((x) => x.label === el);
    if (s) seatClick(s);
  });

  function setPickMode(on) {
    pickMode = !!on;
    root.classList.toggle('picking', pickMode);
  }

  // ── Kamera
  let camAnim = null;
  function resetCamera(dur = 0.9) {
    camAnim = { from: camera.position.clone(), fromT: controls.target.clone(), t: 0, dur };
  }

  // ── Döngü
  const clock = new THREE.Clock();
  let raf = 0;
  let running = false;
  let lastBoard = 0;
  const _w = new THREE.Vector3();

  function update(dt) {
    const now = performance.now();
    if (camAnim) {
      camAnim.t += dt / camAnim.dur;
      const k = ease(clamp01(camAnim.t));
      camera.position.lerpVectors(camAnim.from, CAM_HOME.pos, k);
      controls.target.lerpVectors(camAnim.fromT, CAM_HOME.target, k);
      if (camAnim.t >= 1) camAnim = null;
    }
    const breath = now / 1000;
    for (const s of slots) {
      // Kapak açılıp kapanır
      s.lidOpen += (s.lidTarget - s.lidOpen) * Math.min(1, dt * 4);
      s.hinge.rotation.x = -Math.PI / 2 + s.lidOpen * (Math.PI / 2 + 0.3);
      const typingNow = s.typingUntil > now;
      s.flash = Math.max(0, s.flash - dt * 1.5);
      const glow = s.occ?.online && s.occ.status !== 'away' ? 0.55 + (typingNow ? 0.3 + Math.sin(now / 90) * 0.15 : 0) + s.flash * 0.4 : 0.04;
      s.screenMat.color.copy(pal.accent).multiplyScalar(glow).lerp(new THREE.Color(0x0a0b14), s.occ?.online ? 0.25 : 0.9);
      s.logoMat.color.copy(pal.accent).multiplyScalar(s.occ?.online ? 1 : 0.25);

      // Kendi koltuğum ve koltuk seçme modundaki boş koltuklar parlar
      const free = !s.occ || !s.occ.online;
      const ringOn = (s.occ?.me && !pickMode) || (pickMode && (free || s.occ?.me));
      const target = ringOn ? (pickMode ? 0.55 + Math.sin(now / 260) * 0.3 : 0.75) : 0;
      s.ringMat.opacity += (target - s.ringMat.opacity) * Math.min(1, dt * 6);
      s.ringMat.color.copy(pickMode && free ? pal.accent2 : pal.accent);
      s.ring.visible = s.ringMat.opacity > 0.01;
      s.cushionMat.emissive.copy(pal.accent).multiplyScalar(pickMode && free ? 0.25 + Math.sin(now / 260) * 0.15 : 0);

      if (s.person) {
        if (s.grow < 1) { s.grow = Math.min(1, s.grow + dt * 2.5); s.person.group.scale.setScalar(Math.max(0.01, ease(s.grow))); }
        s.person.torso.scale.y = 1 + Math.sin(breath * 1.7 + s.phase) * 0.015;
        // Baş: biriyle etkileşimdeyse ona döner, yoksa hafifçe sağa sola bakar
        let yaw = Math.sin(breath * 0.35 + s.phase) * 0.25;
        let pitch = typingNow ? 0.28 : 0.05;
        if (s.lookAt && s.lookUntil > now) {
          s.g.worldToLocal(_w.copy(s.lookAt));
          yaw = Math.atan2(_w.x, _w.z);
          yaw = Math.max(-1.2, Math.min(1.2, yaw));
          pitch = -0.15;
        }
        s.person.head.rotation.y += (yaw - s.person.head.rotation.y) * Math.min(1, dt * 5);
        s.person.head.rotation.x += (pitch - s.person.head.rotation.x) * Math.min(1, dt * 5);
      }
    }
    updateTubes(dt, now);
    for (const f of fx) if (!f.update(dt)) { f.dispose?.(); fx.delete(f); }
    if (now - lastBoard > 1000) { lastBoard = now; updateBoard(); }
  }

  const _proj = new THREE.Vector3();
  function updateLabels() {
    const w = renderer.domElement.clientWidth;
    const h = renderer.domElement.clientHeight;
    const now = performance.now();
    for (const s of slots) {
      const show = s.g.visible && (s.occ || pickMode);
      if (!show) { s.label.hidden = true; continue; }
      const seated = s.occ?.online && s.occ.status !== 'away';
      s.g.localToWorld(_proj.set(0, seated ? HEAD_Y + 0.42 : TOP + 0.45, seated ? 0.03 : 0.25));
      _proj.project(camera);
      if (_proj.z > 1) { s.label.hidden = true; continue; }
      s.label.hidden = false;
      const x = (_proj.x * 0.5 + 0.5) * w;
      const y = (-_proj.y * 0.5 + 0.5) * h;
      s.label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      s.label.style.zIndex = String(1000 - Math.round(_proj.z * 1000));
      if (s.statusEl) {
        let st = '';
        if (s.typingUntil > now) st = '<span class="os-typing">yazıyor<i>.</i><i>.</i><i>.</i></span>';
        else st = transferStatus(s) || (!s.occ.online ? 'çevrimdışı' : STATUS_LABEL[s.occ.status] ? STATUS_LABEL[s.occ.status].toLocaleLowerCase('tr') : s.occ.auto && s.occ.me ? 'koltuk seçmediniz' : '');
        if (st !== s.statusText) { s.statusText = st; s.statusEl.innerHTML = st; s.statusEl.hidden = !st; }
      }
    }
  }

  function resize() {
    const w = root.clientWidth, h = root.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // Dar pencerede masanın tamamı görünsün
    camera.fov = w / h < 1.2 ? 52 : 40;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(root);

  function loop() {
    raf = requestAnimationFrame(loop);
    const dt = Math.min(clock.getDelta(), 0.05);
    update(dt);
    controls.update();
    // Kaydırma odanın dışına çıkmasın.
    const tg = controls.target;
    tg.set(Math.max(R.x0, Math.min(R.x1, tg.x)), Math.max(0, Math.min(1.5, tg.y)), Math.max(R.z0, Math.min(R.z1, tg.z)));
    renderer.render(scene, camera);
    updateLabels();
  }

  function start() {
    if (running) return;
    running = true;
    resize();
    clock.getDelta();
    loop();
  }
  function stop() {
    running = false;
    cancelAnimationFrame(raf);
  }

  buildRoom(TIERS[0]); // ilk setPeople gerekirse daha büyük odaya geçer
  camera.position.copy(CAM_HOME.pos).multiplyScalar(1.5).add(v3(6, 4, 0));
  controls.target.copy(CAM_HOME.target);
  applyPalette();
  resetCamera(2.2); // açılışta kamera yukarıdan süzülerek masaya yaklaşır

  return {
    start, stop, setPeople, message, typing, syncTransfers, setPickMode, resetCamera, fpAt, setDropTarget,
    seats: SEATS.length,
    seatName,
    /** Şu anki oda boyu: { id: 'small' | 'medium' | 'large', seats } */
    get room() { return { id: R.id, seats: R.seats }; },
    get pickMode() { return pickMode; },
  };
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const shorten = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));
