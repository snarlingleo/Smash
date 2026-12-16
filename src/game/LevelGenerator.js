/* =====================================================
   LevelGenerator : niveaux prédéfinis, générateur infini, Défi Quotidien
   - PRNG seedé (mulberry32) : mêmes niveaux pour tous les joueurs
   - Les munitions des canons sont calculées à partir des besoins réels
     de la sculpture (VoxelGrid.needsOf) : total munitions = total besoins
   Format de niveau : { name, size:[sx,sy,sz], voxels:[[x,y,z,couleur,type,couleur2], ...] }
   ===================================================== */
import { VoxelGrid, BLOCK } from '../engine/VoxelGrid.js';

/* ---------- Utilitaires déterministes ---------- */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** Clé de date locale AAAA-MM-JJ (Défi Quotidien). */
export function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Empreinte stable d'un niveau (seed des canons pour niveaux partagés/éditeur). */
export function hashLevel(level) {
  let h = 2166136261 >>> 0;
  for (const v of level.voxels) {
    for (let k = 0; k < 5; k++) { h ^= ((v[k] ?? 0) + 1) & 255; h = Math.imul(h, 16777619); }
  }
  return h >>> 0;
}

/* ---------- Constructeur de sculptures ---------- */
class Builder {
  constructor(sx, sy, sz) { this.sx = sx; this.sy = sy; this.sz = sz; this.map = new Map(); }
  key(x, y, z) { return x + this.sx * (y + this.sy * z); }
  inB(x, y, z) { return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz; }
  set(x, y, z, c, t = BLOCK.STANDARD, c2 = -1) {
    if (this.inB(x, y, z)) this.map.set(this.key(x, y, z), [x, y, z, c, t, c2]);
    return this;
  }
  has(x, y, z) { return this.inB(x, y, z) && this.map.has(this.key(x, y, z)); }
  box(x0, y0, z0, x1, y1, z1, c, t = BLOCK.STANDARD) {
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.set(x, y, z, c, t);
    return this;
  }
  exposed(x, y, z) {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      if (!this.has(x + dx, y + dy, z + dz)) return true;
    }
    return false;
  }
  level(name) { return { name, size: [this.sx, this.sy, this.sz], voxels: [...this.map.values()] }; }
}

/* =====================================================
   Niveaux prédéfinis
   Palette : 0 rouge, 1 orange, 2 jaune, 3 vert, 4 cyan, 5 bleu, 6 violet, 7 rose
   ===================================================== */

/** Niveau 1 : pyramide à 4 couleurs, idéale pour apprendre. */
function pyramid() {
  const b = new Builder(7, 4, 7);
  const cols = [4, 3, 2, 0];
  for (let y = 0; y < 4; y++) { const h = 3 - y; b.box(3 - h, y, 3 - h, 3 + h, y, 3 + h, cols[y]); }
  return b.level('Pyramide');
}

/** Niveau 2 : cœur extrudé sur 3 couches. */
function heart() {
  const rows = [
    '.###...###.',
    '#####.#####',
    '###########',
    '###########',
    '.#########.',
    '..#######..',
    '...#####...',
    '....###....',
    '.....#.....'
  ];
  const b = new Builder(11, 9, 3);
  rows.forEach((row, r) => {
    for (let x = 0; x < 11; x++) {
      if (row[x] !== '#') continue;
      for (let z = 0; z < 3; z++) b.set(x, 8 - r, z, z === 1 ? 7 : 0);
    }
  });
  return b.level('Cœur');
}

/** Niveau 3 : sapin avec glace (givre) et bombes (cadeaux piégés). */
function tree() {
  const b = new Builder(7, 10, 7);
  b.set(3, 0, 3, 1); b.set(3, 1, 3, 1);
  const R = { 2: 3, 3: 3, 4: 2, 5: 2, 6: 1, 7: 1 };
  for (const y of Object.keys(R)) { const r = R[y]; b.box(3 - r, +y, 3 - r, 3 + r, +y, 3 + r, 3); }
  b.set(3, 8, 3, 2); b.set(3, 9, 3, 2);                         // étoile
  for (const y of [2, 4, 6]) { b.set(3 + R[y], y, 3, 0); b.set(3 - R[y], y, 3, 0); } // boules rouges
  for (const y of [3, 5]) {
    b.set(3, y, 3 - R[y], 4, BLOCK.ICE);                        // givre
    b.set(3, y, 3 + R[y], 2, BLOCK.BOMB);                       // cadeaux piégés
  }
  return b.level('Sapin');
}

/** Niveau 4 : piano à queue détaillé (clavier, touches noires, corps, couvercle, pupitre). */
function piano() {
  const b = new Builder(12, 7, 6);
  b.box(1, 0, 0, 10, 1, 2, 2);                                  // touches blanches
  b.box(0, 0, 0, 0, 2, 2, 5); b.box(11, 0, 0, 11, 2, 2, 5);     // joues du clavier
  for (const x of [2, 3, 5, 6, 7, 9]) b.box(x, 1, 1, x, 2, 2, 6); // touches noires surélevées
  b.box(0, 0, 3, 11, 3, 5, 5);                                  // corps
  b.box(0, 3, 3, 11, 3, 3, 1);                                  // liseré bois
  b.box(0, 4, 3, 11, 4, 5, 4);                                  // couvercle
  b.box(0, 5, 5, 11, 6, 5, 4);                                  // panneau arrière relevé
  b.box(3, 5, 3, 8, 5, 3, 7); b.box(4, 6, 3, 7, 6, 3, 7);       // pupitre
  return b.level('Piano 3D');
}

const PREDEFINED = [pyramid, heart, tree, piano];
export const PREDEFINED_COUNT = PREDEFINED.length;

/* =====================================================
   Générateur infini équilibré
   ===================================================== */
function paramsFor(n) {
  const t = Math.min(1, Math.max(0, (n - 4) / 45));
  return {
    colors: Math.min(7, 3 + Math.floor((n - 1) / 5)),
    size: Math.min(11, 7 + Math.floor((n - 1) / 6)),
    height: Math.min(6, 4 + Math.floor((n - 1) / 10)),
    ice: n >= 6 ? 0.04 + 0.1 * t : 0,
    bomb: n >= 8 ? 0.02 + 0.02 * t : 0,
    maxBombs: 2 + Math.floor(n / 10),
    locks: n >= 10 ? Math.min(6, 2 + Math.floor(n / 12)) : 0,
    chameleon: n >= 12 ? 0.03 + 0.03 * t : 0
  };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}

/** Remplit le Builder selon l'une des 4 formes (blob, pyramide, anneau, escalier). */
function carve(b, rng) {
  const { sx, sy, sz } = b;
  const cx = (sx - 1) / 2, cz = (sz - 1) / 2;
  const shape = Math.floor(rng() * 4);
  const sym = rng() < 0.65;
  const blobs = [];
  const nb = 2 + Math.floor(rng() * 2);
  for (let k = 0; k < nb; k++) {
    blobs.push({
      x: cx + (rng() - 0.5) * sx * 0.4, y: sy * (0.3 + rng() * 0.35), z: cz + (rng() - 0.5) * sz * 0.4,
      rx: sx * (0.22 + rng() * 0.18), ry: sy * (0.35 + rng() * 0.25), rz: sz * (0.22 + rng() * 0.18)
    });
  }
  const inside = (x, y, z) => {
    const dx = x - cx, dz = z - cz;
    switch (shape) {
      case 0: return blobs.some((o) => ((x - o.x) / o.rx) ** 2 + ((y - o.y) / o.ry) ** 2 + ((z - o.z) / o.rz) ** 2 <= 1);
      case 1: return Math.max(Math.abs(dx), Math.abs(dz)) <= (sx / 2 - 0.5) * (1 - y / (sy + 0.5)) + 0.3;
      case 2: { const r = Math.hypot(dx, dz), R = sx / 2 - 0.3; return r <= R && r >= R * 0.45; }
      default: return x + y * (sx / sy) <= sx - 1 + 0.01 && Math.abs(dz) <= sz / 2 - 0.5;
    }
  };
  for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) for (let x = 0; x < sx; x++) {
    const xs = sym ? Math.min(x, sx - 1 - x) : x;
    if (inside(xs, y, z)) b.set(x, y, z, 0);
  }
  if (b.map.size < 20) b.box(1, 0, 1, sx - 2, Math.min(2, sy - 1), sz - 2, 0);   // repli de sécurité
  return ['Rocher', 'Pyramide', 'Anneau', 'Escalier'][shape];
}

/** Génère un niveau équilibré (déterministe selon n / seed). */
export function generateLevel(n, opts = {}) {
  const rng = mulberry32(opts.seed ?? (n * 7919 + 101));
  const p = { ...paramsFor(n), ...(opts.params || {}) };
  const b = new Builder(p.size, p.height, p.size);
  const shapeName = carve(b, rng);

  // Couleurs : bandes en hauteur, anneaux radiaux ou rayures diagonales
  const palette = shuffle([0, 1, 2, 3, 4, 5, 6, 7], rng).slice(0, p.colors);
  const mode = Math.floor(rng() * 3);
  const phase = rng();
  const cx = (b.sx - 1) / 2, cz = (b.sz - 1) / 2;
  for (const v of b.map.values()) {
    const [x, y, z] = v;
    let f;
    if (mode === 0) f = y / b.sy + phase;
    else if (mode === 1) f = Math.hypot(x - cx, z - cz) / (b.sx * 0.6) + phase;
    else f = (x + z) / (b.sx + b.sz) * 1.6 + y * 0.08 + phase;
    f = f - Math.floor(f);
    if (rng() < 0.08) f = rng();                                  // léger bruit
    v[3] = palette[Math.min(palette.length - 1, Math.floor(f * palette.length))];
  }

  // Blocs spéciaux
  const cells = [...b.map.values()];
  let bombs = 0;
  for (const v of cells) {
    const r = rng();
    if (r < p.ice) v[4] = BLOCK.ICE;
    else if (r < p.ice + p.bomb && bombs < p.maxBombs) { v[4] = BLOCK.BOMB; bombs++; }
    else if (r < p.ice + p.bomb + p.chameleon) {
      v[4] = BLOCK.CHAMELEON;
      const others = palette.filter((c) => c !== v[3]);
      v[5] = others.length ? others[Math.floor(rng() * others.length)] : (v[3] + 4) % 8;
    }
  }
  if (p.locks > 0) {
    const free = shuffle(cells.filter((v) => v[4] === BLOCK.STANDARD), rng);
    const keyCand = free.find((v) => b.exposed(v[0], v[1], v[2]));
    if (keyCand && free.length > p.locks + 4) {
      keyCand[4] = BLOCK.KEY;
      let placed = 0;
      for (const v of free) { if (v !== keyCand && placed < p.locks) { v[4] = BLOCK.LOCK; placed++; } }
    }
  }
  return b.level(opts.name || `${shapeName} ${n}`);
}

/* =====================================================
   Canons : répartition exacte des munitions
   ===================================================== */

/** Profondeur moyenne d'épluchage par couleur (0 = surface). Sert à ordonner les canons. */
function colorDepth(level) {
  const [sx, sy, sz] = level.size;
  const set = new Map();
  for (const v of level.voxels) set.set(v[0] + sx * (v[1] + sy * v[2]), v);
  const sum = new Array(8).fill(0), cnt = new Array(8).fill(0);
  let layer = 0;
  while (set.size && layer < 40) {
    const peel = [];
    for (const [k, v] of set) {
      const [x, y, z] = v;
      let exp = false;
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= sx || ny >= sy || nz >= sz || !set.has(nx + sx * (ny + sy * nz))) { exp = true; break; }
      }
      if (exp) peel.push(k);
    }
    for (const k of peel) {
      const v = set.get(k);
      const cols = [v[3]];
      if (v[4] === BLOCK.CHAMELEON) cols.push(v[5] >= 0 ? v[5] : (v[3] + 4) % 8);
      for (const c of cols) { sum[c] += layer; cnt[c]++; }
      set.delete(k);
    }
    layer++;
  }
  return sum.map((s, i) => (cnt[i] ? s / cnt[i] : 0));
}

/**
 * Construit les colonnes de canons : [[{c, n}, ...], ...] (premier = canon de tête).
 * La somme des munitions par couleur est EXACTEMENT égale aux besoins de la sculpture.
 */
export function buildColumns(level, opts = {}) {
  const rng = mulberry32(opts.seed ?? hashLevel(level));
  const needs = VoxelGrid.needsOf(level);
  const total = needs.reduce((a, b) => a + b, 0);
  const nCols = opts.cols ?? ((total > 170 || needs.filter((x) => x > 0).length >= 5) ? 4 : 3);
  const depth = colorDepth(level);
  const list = [];

  needs.forEach((N, c) => {
    if (N <= 0) return;
    let k = N <= 12 ? 1 : Math.max(1, Math.round(N / (14 + rng() * 10)));
    if (k >= 2 && rng() < 0.6) k = Math.max(3, Math.round(k / 3) * 3);   // favorise les fusions par 3
    k = Math.max(1, Math.min(k, Math.floor(N / 3)));
    const parts = new Array(k).fill(Math.floor(N / k));
    for (let i = 0; i < N - parts.reduce((a, b) => a + b, 0); i++) parts[i % k]++;
    for (let j = 0; j < k - 1; j++) {                                    // variation de taille
      const d = Math.floor((rng() - 0.5) * parts[j] * 0.5);
      if (parts[j] + d >= 3 && parts[j + 1] - d >= 3) { parts[j] += d; parts[j + 1] -= d; }
    }
    for (const n of parts) list.push({ c, n, key: depth[c] + rng() * 1.2 });
  });

  list.sort((a, b) => a.key - b.key);                                    // couleurs de surface d'abord
  const columns = Array.from({ length: nCols }, () => []);
  list.forEach((o, i) => columns[i % nCols].push({ c: o.c, n: o.n }));
  return columns.filter((col) => col.length);
}

/** Vérifie que les munitions couvrent exactement les besoins de chaque couleur. */
export function validateAmmo(level, columns) {
  const needs = VoxelGrid.needsOf(level);
  const have = new Array(8).fill(0);
  for (const col of columns) for (const c of col) have[c.c] += c.n;
  return needs.every((n, i) => n === have[i]);
}

/* ---------- API publique ---------- */

/** Prépare un niveau quelconque (éditeur, partage) : renvoie { level, columns }. */
export function prepareCustom(level, seed) {
  return { level, columns: buildColumns(level, { seed }) };
}

/** Niveau de campagne n (1-indexé) : prédéfini puis généré à l'infini. */
export function getCampaignLevel(n) {
  const level = n <= PREDEFINED_COUNT ? PREDEFINED[n - 1]() : generateLevel(n);
  return { level, columns: buildColumns(level, { seed: n * 104729 + 7 }) };
}

/** Défi Quotidien : seed dérivé de la date du jour, identique pour tous les joueurs. */
export function getDailyLevel(key = todayKey()) {
  const seed = hashString('cubesmash-daily-' + key);
  const rng = mulberry32(seed);
  const level = generateLevel(16 + Math.floor(rng() * 14), {
    seed, name: `Défi ${key}`,
    params: { size: 9 + Math.floor(rng() * 2), height: 5 }
  });
  return { level, columns: buildColumns(level, { seed: seed ^ 0x9e3779b9 }) };
}
