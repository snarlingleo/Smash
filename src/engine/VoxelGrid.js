/* =====================================================
   VoxelGrid : sculpture voxel 3D
   - Grille x,y,z, un seul InstancedMesh (atlas de textures procédural)
   - Baked AO dessiné sur canvas 2D, décalage UV par instance (aTile)
   - Exposition en surface, blocs spéciaux, particules, boosters
   Convention d'index de cellule : i = x + sx * (y + sy * z)
   Format de niveau : { name, size:[sx,sy,sz], voxels:[[x,y,z,couleur,type,couleur2], ...] }
   ===================================================== */
import * as THREE from 'three';

/** Mini bus d'événements partagé par les modules du moteur. */
export class Emitter {
  constructor() { this._m = new Map(); }
  on(name, fn) {
    if (!this._m.has(name)) this._m.set(name, new Set());
    this._m.get(name).add(fn);
    return () => this.off(name, fn);
  }
  off(name, fn) { const s = this._m.get(name); if (s) s.delete(fn); }
  emit(name, data) { const s = this._m.get(name); if (s) for (const fn of [...s]) fn(data); }
  clear() { this._m.clear(); }
}

export const BLOCK = Object.freeze({ EMPTY: 0, STANDARD: 1, ICE: 2, BOMB: 3, LOCK: 4, KEY: 5, CHAMELEON: 6 });
export const PALETTE = ['#ef476f', '#ff9f1c', '#ffd166', '#06d6a0', '#4cc9f0', '#4361ee', '#9b5de5', '#f15bb5'];
export const COLOR_NAMES = ['Rouge', 'Orange', 'Jaune', 'Vert', 'Cyan', 'Bleu', 'Violet', 'Rose'];
/** Symboles textuels du mode daltonien (mêmes formes que drawSymbol). */
export const COLOR_SYMBOLS = ['●', '■', '▲', '◆', '★', '✚', '⬢', '✖'];

const TILE = 128, COLS = 8, ROWS = 8;
const PMAX = 600;                 // capacité du pool de particules
const ZERO = new THREE.Matrix4().makeScale(1e-5, 1e-5, 1e-5);
const ICE_TINT = new THREE.Color('#cdeeff');
const DARK_TINT = new THREE.Color('#222633');
const GREY_TINT = new THREE.Color('#8b90a0');

/* ---------- Dessin des symboles (daltonisme) ---------- */
export function drawSymbol(ctx, idx, cx, cy, r, fill = '#fff', stroke = 'rgba(0,0,0,.7)') {
  const poly = (pts) => {
    ctx.moveTo(cx + pts[0][0] * r, cy + pts[0][1] * r);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(cx + pts[i][0] * r, cy + pts[i][1] * r);
    ctx.closePath();
  };
  const t = 0.33;
  const plus = [[-t, -1], [t, -1], [t, -t], [1, -t], [1, t], [t, t], [t, 1], [-t, 1], [-t, t], [-1, t], [-1, -t], [-t, -t]];
  ctx.save();
  ctx.beginPath();
  switch (((idx % 8) + 8) % 8) {
    case 0: ctx.arc(cx, cy, r, 0, Math.PI * 2); break;
    case 1: poly([[-.85, -.85], [.85, -.85], [.85, .85], [-.85, .85]]); break;
    case 2: poly([[0, -1], [1, .8], [-1, .8]]); break;
    case 3: poly([[0, -1.1], [.9, 0], [0, 1.1], [-.9, 0]]); break;
    case 4: {
      const pts = [];
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? 0.45 : 1.05;
        pts.push([Math.cos(a) * rr, Math.sin(a) * rr]);
      }
      poly(pts); break;
    }
    case 5: poly(plus); break;
    case 6: {
      const pts = [];
      for (let k = 0; k < 6; k++) pts.push([Math.cos(k * Math.PI / 3), Math.sin(k * Math.PI / 3)]);
      poly(pts); break;
    }
    default: { // croix : le « plus » tourné de 45°
      const c = Math.SQRT1_2 * 1.1;
      poly(plus.map(([x, y]) => [x * c - y * c, x * c + y * c]));
    }
  }
  ctx.lineWidth = Math.max(2, r * 0.18);
  ctx.lineJoin = 'round';
  if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

/* ---------- Atlas de textures procédural (AO cuit dans le canvas) ---------- */
function drawAO(ctx) {
  const T = TILE, e = 28;
  const edge = (x0, y0, x1, y1, rx, ry, rw, rh) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, 'rgba(0,0,0,.45)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(rx, ry, rw, rh);
  };
  edge(0, 0, 0, e, 0, 0, T, e);
  edge(0, T, 0, T - e, 0, T - e, T, e);
  edge(0, 0, e, 0, 0, 0, e, T);
  edge(T, 0, T - e, 0, T - e, 0, e, T);
  for (const [cx, cy] of [[0, 0], [T, 0], [0, T], [T, T]]) {
    const r = e * 1.6;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(0,0,0,.4)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx === 0 ? 0 : T - r, cy === 0 ? 0 : T - r, r, r);
  }
  ctx.strokeStyle = 'rgba(255,255,255,.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(5, 5, T - 10, T - 10);
}

/** Icônes sombres (multipliées par la couleur d'instance) selon l'indice de type. */
const ICONS = [
  null, // 0 standard
  (ctx) => { // 1 glace
    ctx.strokeStyle = 'rgba(30,100,160,.55)'; ctx.lineWidth = 3; ctx.beginPath();
    ctx.moveTo(18, 40); ctx.lineTo(60, 62); ctx.lineTo(110, 30);
    ctx.moveTo(60, 62); ctx.lineTo(46, 112); ctx.moveTo(60, 62); ctx.lineTo(98, 98); ctx.stroke();
  },
  (ctx) => { // 2 glace fissurée
    ICONS[1](ctx);
    ctx.strokeStyle = 'rgba(10,30,60,.9)'; ctx.lineWidth = 4; ctx.lineJoin = 'round'; ctx.beginPath();
    ctx.moveTo(66, 8); ctx.lineTo(50, 40); ctx.lineTo(76, 58); ctx.lineTo(46, 88); ctx.lineTo(72, 120); ctx.stroke();
  },
  (ctx) => { // 3 bombe
    ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(60, 74, 30, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.55)'; ctx.beginPath(); ctx.arc(50, 63, 8, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#333'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(78, 52); ctx.quadraticCurveTo(92, 44, 94, 28); ctx.stroke();
    drawSymbol(ctx, 4, 95, 26, 12, '#ffcf40', '#7a3b00');
  },
  (ctx) => { // 4 cadenas
    ctx.fillStyle = '#222'; ctx.fillRect(34, 60, 60, 46);
    ctx.strokeStyle = '#222'; ctx.lineWidth = 9; ctx.beginPath(); ctx.arc(64, 60, 19, Math.PI, 0); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(64, 80, 6, 0, Math.PI * 2); ctx.fill(); ctx.fillRect(61, 82, 6, 14);
  },
  (ctx) => { // 5 clé
    ctx.strokeStyle = '#222'; ctx.lineWidth = 9; ctx.beginPath(); ctx.arc(44, 64, 20, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#222'; ctx.fillRect(62, 59, 50, 10); ctx.fillRect(94, 69, 9, 16); ctx.fillRect(78, 69, 9, 12);
  },
  (ctx) => { // 6 caméléon : spirale
    ctx.strokeStyle = 'rgba(20,20,30,.7)'; ctx.lineWidth = 6; ctx.beginPath();
    for (let a = 0; a < Math.PI * 4; a += 0.2) {
      const r = 4 + a * 3.6, x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
      if (a === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
];

function drawTile(ctx, x, y, typeIdx, sym) {
  const T = TILE;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath(); ctx.rect(0, 0, T, T); ctx.clip();
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, T, T);
  const g = ctx.createLinearGradient(0, 0, T, T);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,.10)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, T, T);
  if (ICONS[typeIdx]) ICONS[typeIdx](ctx);
  if (sym >= 0) {
    if (typeIdx === 0) drawSymbol(ctx, sym, T / 2, T / 2, 34, 'rgba(15,15,25,.85)', '#fff');
    else drawSymbol(ctx, sym, T - 30, T - 30, 17, 'rgba(15,15,25,.9)', '#fff');
  }
  drawAO(ctx);
  ctx.restore();
}

/** Ligne 0 : types ; lignes 1-7 : type + symbole de couleur (mode daltonien). */
function buildAtlas() {
  const cv = document.createElement('canvas');
  cv.width = COLS * TILE; cv.height = ROWS * TILE;
  const ctx = cv.getContext('2d');
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      if (row === 0) drawTile(ctx, col * TILE, 0, col > 6 ? 0 : col, -1);
      else drawTile(ctx, col * TILE, row * TILE, row - 1, col);
    }
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function shade(hex, f) {
  const c = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.round(((c >> 16) & 255) * f));
  const g = Math.min(255, Math.round(((c >> 8) & 255) * f));
  const b = Math.min(255, Math.round((c & 255) * f));
  return `rgb(${r},${g},${b})`;
}

/* =====================================================
   Classe VoxelGrid
   ===================================================== */
export class VoxelGrid {
  /** @param {THREE.Object3D} parent groupe de la scène qui portera la sculpture */
  constructor(parent) {
    this.group = new THREE.Group();
    parent.add(this.group);
    this.events = new Emitter();
    this.atlas = buildAtlas();
    this.material = this._makeMaterial();
    this.mesh = null;
    this.loaded = false;
    this.sx = this.sy = this.sz = 0;
    this.colorblind = false;
    this.anims = new Map();
    this.delayed = [];
    this.highlight = { color: -1, t: 0 };
    this.radius = 7;
    this.bottomY = -6;
    this.total = 0; this.alive = 0; this.destroyed = 0;
    this.keysAlive = 0;
    this._need = new Array(8).fill(0);
    this._needDirty = true;
    this._cleared = false;
    this._dummy = new THREE.Object3D();
    this._col = new THREE.Color();
    this._v = new THREE.Vector3();
    this._w = new THREE.Vector3();
    this._initParticles();
    this._initFlashes();
    this._initFx();
  }

  /* ---------- Matériau : MeshStandardMaterial + décalage UV par instance ---------- */
  _makeMaterial() {
    const m = new THREE.MeshStandardMaterial({ map: this.atlas, roughness: 0.52, metalness: 0.04 });
    const sx = (1 / COLS).toFixed(6), sy = (1 / ROWS).toFixed(6);
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aTile;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
#ifdef USE_MAP
  vMapUv = vMapUv * vec2(${sx}, ${sy}) + aTile;
#endif`);
    };
    m.customProgramCacheKey = () => 'voxel-atlas-v1';
    return m;
  }

  /* ---------- Chargement / déchargement ---------- */
  idx(x, y, z) { return x + this.sx * (y + this.sy * z); }
  inBounds(x, y, z) { return x >= 0 && y >= 0 && z >= 0 && x < this.sx && y < this.sy && z < this.sz; }

  /** Charge un niveau. */
  load(level) {
    this.clear();
    const [sx, sy, sz] = level.size;
    this.sx = sx; this.sy = sy; this.sz = sz;
    const N = sx * sy * sz;
    this.type = new Uint8Array(N);
    this.color = new Int8Array(N);
    this.color2 = new Int8Array(N).fill(-1);
    this.hp = new Uint8Array(N);
    this.exposed = new Uint8Array(N);
    this.pending = new Uint8Array(N);
    this.inst = new Int32Array(N).fill(-1);
    this.cells = [];
    this.keysAlive = 0;

    for (const v of level.voxels) {
      const [x, y, z, c, t = 1, c2 = -1] = v;
      if (!this.inBounds(x, y, z)) continue;
      const i = this.idx(x, y, z);
      if (this.type[i]) continue;
      this.type[i] = t;
      this.color[i] = ((c % 8) + 8) % 8;
      this.hp[i] = (t === BLOCK.ICE || t === BLOCK.CHAMELEON) ? 2 : 1;
      if (t === BLOCK.CHAMELEON) this.color2[i] = c2 >= 0 ? c2 % 8 : (this.color[i] + 4) % 8;
      if (t === BLOCK.KEY) this.keysAlive++;
      this.cells.push(i);
    }
    // Sécurité : des cadenas sans clé seraient indestructibles → ils deviennent standards
    if (this.keysAlive === 0) for (const i of this.cells) if (this.type[i] === BLOCK.LOCK) this.type[i] = BLOCK.STANDARD;

    const n = Math.max(1, this.cells.length);
    const geo = new THREE.BoxGeometry(0.96, 0.96, 0.96);
    this.tileAttr = new THREE.InstancedBufferAttribute(new Float32Array(n * 2), 2);
    geo.setAttribute('aTile', this.tileAttr);
    this.mesh = new THREE.InstancedMesh(geo, this.material, n);
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = this.cells.length;
    this.group.add(this.mesh);

    this.cells.forEach((cell, k) => { this.inst[cell] = k; });
    for (const i of this.cells) this.exposed[i] = this._calcExposed(i) ? 1 : 0;
    for (const i of this.cells) { this._setMatrix(i); this._setLook(i); }
    this._mDirty = this._cDirty = this._tDirty = true;
    this._flushBuffers();

    this.total = this.alive = this.cells.length;
    this.destroyed = 0;
    this.radius = 0.5 * Math.sqrt(sx * sx + sy * sy + sz * sz);
    this.bottomY = -sy / 2;
    this.initialNeed = this._computeNeed().slice();
    this._needDirty = true;
    this._cleared = false;
    this.loaded = true;
    this.name = level.name || '';
  }

  /** Libère les ressources du niveau courant. */
  clear() {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh.dispose();
      this.mesh = null;
    }
    this.anims.clear();
    this.delayed.length = 0;
    this.pl.fill(0);
    this._pAlive = 0;
    for (let k = 0; k < PMAX; k++) this.pmesh.setMatrixAt(k, ZERO);
    this.pmesh.instanceMatrix.needsUpdate = true;
    this.ufo.active = false; this.ufo.obj.visible = false;
    this.drone.active = false; this.drone.obj.visible = false;
    this.highlight.color = -1; this.highlight.t = 0;
    this.loaded = false;
    this.alive = this.total = 0;
  }

  dispose() {
    this.clear();
    this.atlas.dispose();
    this.material.dispose();
    this.pmesh.geometry.dispose(); this.pmesh.material.dispose();
    this.group.removeFromParent();
  }

  setColorblind(v) {
    this.colorblind = !!v;
    if (!this.loaded) return;
    for (const i of this.cells) if (this.type[i]) this._setLook(i);
    this._cDirty = this._tDirty = true;
  }

  /** Met en évidence les cubes exposés d'une couleur (loupe tactique). */
  highlightColor(color, seconds = 4) {
    this.highlight.color = color;
    this.highlight.t = seconds;
    this._refreshAllLooks();
  }

  _refreshAllLooks() {
    if (!this.loaded) return;
    for (const i of this.cells) if (this.type[i]) this._setLook(i);
    this._cDirty = this._tDirty = true;
  }

  /* ---------- Coordonnées ---------- */
  _local(i, out) {
    const x = i % this.sx, y = Math.floor(i / this.sx) % this.sy, z = Math.floor(i / (this.sx * this.sy));
    return out.set(x - (this.sx - 1) / 2, y - (this.sy - 1) / 2, z - (this.sz - 1) / 2);
  }
  /** Position monde du centre d'une cellule. */
  worldPos(i, out = new THREE.Vector3()) {
    this.group.updateWorldMatrix(true, false);
    return this.group.localToWorld(this._local(i, out));
  }

  /* ---------- Exposition ---------- */
  _calcExposed(i) {
    const x = i % this.sx, y = Math.floor(i / this.sx) % this.sy, z = Math.floor(i / (this.sx * this.sy));
    const D = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
    for (const [dx, dy, dz] of D) {
      const nx = x + dx, ny = y + dy, nz = z + dz;
      if (!this.inBounds(nx, ny, nz)) return true;            // bordure extérieure
      if (this.type[this.idx(nx, ny, nz)] === BLOCK.EMPTY) return true; // face adjacente vide
    }
    return false;
  }

  _refreshNeighbors(i) {
    const x = i % this.sx, y = Math.floor(i / this.sx) % this.sy, z = Math.floor(i / (this.sx * this.sy));
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const nx = x + dx, ny = y + dy, nz = z + dz;
      if (!this.inBounds(nx, ny, nz)) continue;
      const n = this.idx(nx, ny, nz);
      if (!this.type[n]) continue;
      const e = this._calcExposed(n) ? 1 : 0;
      if (e !== this.exposed[n]) {
        this.exposed[n] = e;
        if (this.highlight.color >= 0) { this._setLook(n); this._cDirty = this._tDirty = true; }
      }
    }
  }

  /** Un bloc est-il ciblable ? (présent, exposé, cadenas non protégé) */
  isTargetable(i) {
    return this.type[i] !== BLOCK.EMPTY && this.exposed[i] === 1 && !(this.type[i] === BLOCK.LOCK && this.keysAlive > 0);
  }

  _capacity(i) { return this.type[i] === BLOCK.ICE ? this.hp[i] : 1; }

  /** Cible exposée de la couleur donnée la plus proche du point monde (-1 si aucune). */
  findTarget(color, fromWorld) {
    if (!this.loaded) return -1;
    this.group.updateWorldMatrix(true, false);
    const p = this._w.copy(fromWorld);
    this.group.worldToLocal(p);
    const cx = (this.sx - 1) / 2, cy = (this.sy - 1) / 2, cz = (this.sz - 1) / 2;
    let best = -1, bd = Infinity;
    for (const i of this.cells) {
      if (this.type[i] === BLOCK.EMPTY || this.color[i] !== color || !this.isTargetable(i)) continue;
      if (this._capacity(i) - this.pending[i] <= 0) continue;
      const x = (i % this.sx) - cx, y = (Math.floor(i / this.sx) % this.sy) - cy, z = Math.floor(i / (this.sx * this.sy)) - cz;
      const dx = x - p.x, dy = y - p.y, dz = z - p.z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  /** Nombre de cibles exposées d'une couleur (ignore les tirs en vol). */
  countTargets(color) {
    let n = 0;
    if (!this.loaded) return 0;
    for (const i of this.cells) if (this.type[i] && this.color[i] === color && this.isTargetable(i)) n++;
    return n;
  }

  reserve(i) { this.pending[i]++; }
  release(i) { if (this.pending[i] > 0) this.pending[i]--; }

  /* ---------- Besoins en munitions ---------- */
  _computeNeed() {
    const n = this._need.fill(0);
    for (const i of this.cells) {
      const t = this.type[i];
      if (!t) continue;
      const c = this.color[i];
      if (t === BLOCK.ICE) n[c] += this.hp[i];
      else if (t === BLOCK.CHAMELEON && this.hp[i] >= 2) { n[c]++; n[this.color2[i]]++; }
      else n[c]++;
    }
    return n;
  }
  /** Munitions restantes nécessaires pour la couleur (0 = canons de cette couleur inutiles). */
  remainingNeed(color) {
    if (this._needDirty) { this._computeNeed(); this._needDirty = false; }
    return this._need[color];
  }
  /** Besoins initiaux par couleur (borne haute : une bombe peut économiser des tirs). */
  ammoNeeds() { return this.initialNeed.slice(); }

  /** Besoins par couleur calculés directement depuis un niveau (utile au générateur). */
  static needsOf(level) {
    const n = new Array(8).fill(0);
    for (const v of level.voxels) {
      const [, , , c, t = 1, c2 = -1] = v;
      if (t === BLOCK.ICE) n[c] += 2;
      else if (t === BLOCK.CHAMELEON) { n[c]++; n[c2 >= 0 ? c2 : (c + 4) % 8]++; }
      else n[c]++;
    }
    return n;
  }

  progress() { return this.total ? this.destroyed / this.total : 0; }

  /* ---------- Rendu des instances ---------- */
  _setMatrix(i, s = 1, ox = 0, oy = 0, oz = 0) {
    const k = this.inst[i];
    if (k < 0) return;
    this._local(i, this._v);
    const d = this._dummy;
    d.position.set(this._v.x + ox, this._v.y + oy, this._v.z + oz);
    d.rotation.set(0, 0, 0);
    d.scale.setScalar(s);
    d.updateMatrix();
    this.mesh.setMatrixAt(k, d.matrix);
    this._mDirty = true;
  }

  _setLook(i) {
    const k = this.inst[i];
    if (k < 0) return;
    const t = this.type[i], c = this.color[i];
    const col = this._col.set(PALETTE[c]);
    let ti = 0;
    switch (t) {
      case BLOCK.ICE: ti = this.hp[i] >= 2 ? 1 : 2; col.lerp(ICE_TINT, this.hp[i] >= 2 ? 0.5 : 0.35); break;
      case BLOCK.BOMB: ti = 3; col.lerp(DARK_TINT, 0.45); break;
      case BLOCK.LOCK: if (this.keysAlive > 0) { ti = 4; col.lerp(GREY_TINT, 0.4); } break;
      case BLOCK.KEY: ti = 5; break;
      case BLOCK.CHAMELEON: ti = 6; break;
      default: break;
    }
    if (this.highlight.color === c && this.exposed[i]) col.multiplyScalar(1.4);
    this.mesh.setColorAt(k, col);
    const row = this.colorblind ? ti + 1 : 0;
    const colIdx = this.colorblind ? c : ti;
    this.tileAttr.setXY(k, colIdx / COLS, 1 - (row + 1) / ROWS);
    this._cDirty = this._tDirty = true;
  }

  _flushBuffers() {
    if (!this.mesh) return;
    if (this._mDirty) { this.mesh.instanceMatrix.needsUpdate = true; this._mDirty = false; }
    if (this._cDirty && this.mesh.instanceColor) { this.mesh.instanceColor.needsUpdate = true; this._cDirty = false; }
    if (this._tDirty) { this.tileAttr.needsUpdate = true; this._tDirty = false; }
  }

  /* ---------- Impacts et destruction ---------- */

  /**
   * Applique l'impact d'un projectile de couleur `color` sur la cellule i.
   * @returns {{result:'miss'|'blocked'|'crack'|'change'|'destroyed'|'bomb', index:number, destroyed:number}}
   */
  hit(i, color) {
    const before = this.destroyed;
    const out = (result) => ({ result, index: i, destroyed: this.destroyed - before });
    if (i < 0 || !this.loaded || this.type[i] === BLOCK.EMPTY || this.color[i] !== color) return out('miss');
    const t = this.type[i];
    if (t === BLOCK.LOCK && this.keysAlive > 0) {
      this.anims.set(i, { t: 0, kind: 'shake' });
      this.events.emit('blocked', { index: i });
      return out('blocked');
    }
    if (t === BLOCK.ICE) {
      this.hp[i]--;
      if (this.hp[i] > 0) {
        this._setLook(i);
        this.anims.set(i, { t: 0, kind: 'pop' });
        this.events.emit('ice', { index: i });
        return out('crack');
      }
      this._destroy(i, 'explode');
      return out('destroyed');
    }
    if (t === BLOCK.CHAMELEON) {
      this.hp[i]--;
      if (this.hp[i] > 0) {
        this.color[i] = this.color2[i];     // la couleur change à chaque impact
        this._needDirty = true;
        this._setLook(i);
        this.anims.set(i, { t: 0, kind: 'pop' });
        this.events.emit('chameleon', { index: i });
        return out('change');
      }
      this._destroy(i, 'explode');
      return out('destroyed');
    }
    if (t === BLOCK.BOMB) { this._detonate(i); return out('bomb'); }
    this._destroy(i, 'explode');
    return out('destroyed');
  }

  /** Détruit une cellule (sans logique d'impact). */
  _destroy(i, style = 'explode', center = null) {
    const t = this.type[i];
    if (t === BLOCK.EMPTY) return false;
    const c = this.color[i];
    this._burst(i, style, center);
    const pos = this.worldPos(i, new THREE.Vector3());
    this.type[i] = BLOCK.EMPTY;
    this.hp[i] = 0; this.pending[i] = 0; this.exposed[i] = 0;
    this.alive--; this.destroyed++;
    this._needDirty = true;
    this.anims.delete(i);
    const k = this.inst[i];
    if (k >= 0) { this.mesh.setMatrixAt(k, ZERO); this._mDirty = true; }
    this._refreshNeighbors(i);
    if (t === BLOCK.KEY) {
      this.keysAlive--;
      if (this.keysAlive === 0) { this._refreshAllLooks(); this.events.emit('unlock', {}); }
    }
    this.events.emit('destroy', { index: i, color: c, type: t, position: pos });
    return true;
  }

  /** Bombe : explosion 3x3x3 ; les bombes voisines explosent en chaîne. */
  _detonate(i) {
    const x = i % this.sx, y = Math.floor(i / this.sx) % this.sy, z = Math.floor(i / (this.sx * this.sy));
    this._local(i, this._v);
    this._flash(this._v, 0xffb703, 2.3, 0.45);
    this._destroy(i, 'explode');
    this.events.emit('bomb', { index: i });
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy && !dz) continue;
      const nx = x + dx, ny = y + dy, nz = z + dz;
      if (!this.inBounds(nx, ny, nz)) continue;
      const n = this.idx(nx, ny, nz);
      const t = this.type[n];
      if (!t) continue;
      if (t === BLOCK.LOCK && this.keysAlive > 0) continue;  // cadenas invulnérables
      if (t === BLOCK.BOMB) { this._schedule(n, 0.12, 'bomb'); continue; }
      this._destroy(n, 'explode');
    }
  }

  _schedule(i, delay, mode, style = 'explode', center = null) {
    this.delayed.push({ i, t: delay, mode, style, center });
  }

  /* ---------- Boosters ---------- */

  /** Meilleure ligne (selon X) ou colonne (selon Y) à détruire. */
  bestLine() {
    let best = { count: 0, cells: [], axis: 'x' };
    for (let z = 0; z < this.sz; z++) for (let y = 0; y < this.sy; y++) {
      const cells = [];
      for (let x = 0; x < this.sx; x++) { const i = this.idx(x, y, z); if (this.type[i]) cells.push(i); }
      if (cells.length > best.count) best = { count: cells.length, cells, axis: 'x' };
    }
    for (let z = 0; z < this.sz; z++) for (let x = 0; x < this.sx; x++) {
      const cells = [];
      for (let y = 0; y < this.sy; y++) { const i = this.idx(x, y, z); if (this.type[i]) cells.push(i); }
      if (cells.length > best.count) best = { count: cells.length, cells, axis: 'y' };
    }
    return best;
  }

  /** Booster Super-Canon : détruit une rangée/colonne entière. */
  superCannon() {
    if (!this.loaded) return null;
    const line = this.bestLine();
    if (!line.count) return null;
    line.cells.forEach((i, n) => this._schedule(i, n * 0.045, 'force', 'explode'));
    const mid = line.cells[Math.floor(line.cells.length / 2)];
    this._local(mid, this._v);
    this._flash(this._v, 0xffffff, 1.4, 0.35);
    return { count: line.count, axis: line.axis, center: this.worldPos(mid) };
  }

  /** Booster Hélice : détruit les cubes « bloquants » (ceux qui libèrent le plus de cubes cachés). */
  droneStrike(n = 8) {
    if (!this.loaded) return null;
    const scored = [];
    for (const i of this.cells) {
      if (!this.type[i] || !this.exposed[i]) continue;
      const x = i % this.sx, y = Math.floor(i / this.sx) % this.sy, z = Math.floor(i / (this.sx * this.sy));
      let s = 0;
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = x + dx, ny = y + dy, nz = z + dz;
        if (!this.inBounds(nx, ny, nz)) continue;
        const j = this.idx(nx, ny, nz);
        if (this.type[j] && !this.exposed[j]) s++;
      }
      if (this.type[i] === BLOCK.KEY && this.keysAlive > 0) s += 50;      // la clé débloque les cadenas
      if (this.type[i] === BLOCK.BOMB) s += 1;
      scored.push({ i, s: s + Math.random() * 0.5 });
    }
    if (!scored.length) return null;
    scored.sort((a, b) => b.s - a.s);
    const picks = scored.slice(0, n).map((o) => o.i);
    const step = 0.2;
    picks.forEach((i, k) => this._schedule(i, k * step + 0.25, 'force', 'explode'));
    this.drone.cells = picks.map((i) => this._local(i, new THREE.Vector3()));
    this.drone.t = 0; this.drone.step = step; this.drone.active = true; this.drone.obj.visible = true;
    return { count: picks.length, center: this.worldPos(picks[0]) };
  }

  /** Booster OVNI : aspire une zone sphérique (la plus dense) de cubes. */
  ufoStrike(radius = 3.3) {
    if (!this.loaded || !this.alive) return null;
    const pts = this.cells.filter((i) => this.type[i]).map((i) => ({ i, p: this._local(i, new THREE.Vector3()) }));
    let best = null, bestCount = -1;
    const r2 = radius * radius;
    for (const a of pts) {
      let c = 0;
      for (const b of pts) if (a.p.distanceToSquared(b.p) <= r2) c++;
      if (c > bestCount) { bestCount = c; best = a; }
    }
    const center = best.p.clone();
    const inside = pts.filter((o) => o.p.distanceToSquared(center) <= r2)
      .sort((a, b) => a.p.distanceTo(center) - b.p.distanceTo(center));
    const top = center.clone().add(new THREE.Vector3(0, 6, 0));
    inside.forEach((o, k) => this._schedule(o.i, 0.55 + k * 0.012, 'force', 'suck', top));
    this.ufo.center.copy(center); this.ufo.radius = radius; this.ufo.t = 0;
    this.ufo.dur = 0.55 + inside.length * 0.012 + 0.5; this.ufo.active = true; this.ufo.obj.visible = true;
    this.ufo.beam.scale.set(radius / 2.2, 1, radius / 2.2);
    return { count: inside.length, center: this.worldPos(best.i) };
  }

  /* ---------- Particules d'explosion ---------- */
  _initParticles() {
    const geo = new THREE.BoxGeometry(0.24, 0.24, 0.24);
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
    this.pmesh = new THREE.InstancedMesh(geo, mat, PMAX);
    this.pmesh.frustumCulled = false;
    this.pmesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.pp = new Float32Array(PMAX * 3);
    this.pv = new Float32Array(PMAX * 3);
    this.pl = new Float32Array(PMAX);   // vie restante
    this.pm = new Float32Array(PMAX);   // vie max
    this.pg = new Float32Array(PMAX);   // multiplicateur de gravité
    this.ps = new Float32Array(PMAX);   // taille
    const c = new THREE.Color(0xffffff);
    for (let k = 0; k < PMAX; k++) { this.pmesh.setMatrixAt(k, ZERO); this.pmesh.setColorAt(k, c); }
    this.group.add(this.pmesh);
    this._pn = 0; this._pAlive = 0;
  }

  _spawn(x, y, z, vx, vy, vz, col, life, size, grav) {
    const k = this._pn = (this._pn + 1) % PMAX, k3 = k * 3;
    this.pp[k3] = x; this.pp[k3 + 1] = y; this.pp[k3 + 2] = z;
    this.pv[k3] = vx; this.pv[k3 + 1] = vy; this.pv[k3 + 2] = vz;
    this.pl[k] = this.pm[k] = life; this.pg[k] = grav; this.ps[k] = size;
    this.pmesh.setColorAt(k, col);
    this.pmesh.instanceColor.needsUpdate = true;
    this._pAlive++;
  }

  _burst(i, style, center) {
    const p = this._local(i, this._v);
    this._col.set(PALETTE[this.color[i]]);
    const len = Math.hypot(p.x, p.y, p.z) || 1;
    for (let n = 0; n < 5; n++) {
      if (style === 'suck' && center) {
        const dx = center.x - p.x, dy = center.y - p.y, dz = center.z - p.z, l = Math.hypot(dx, dy, dz) || 1, sp = 6 + Math.random() * 4;
        this._spawn(p.x, p.y, p.z, dx / l * sp, dy / l * sp, dz / l * sp, this._col, 0.5 + Math.random() * 0.2, 0.9, 0);
      } else {
        const sp = 3;
        this._spawn(p.x, p.y, p.z,
          p.x / len * sp + (Math.random() - 0.5) * 5,
          2 + Math.random() * 5,
          p.z / len * sp + (Math.random() - 0.5) * 5,
          this._col, 0.6 + Math.random() * 0.4, 0.6 + Math.random() * 0.6, 1);
      }
    }
  }

  _updateParticles(dt) {
    if (!this._pAlive) return;
    let alive = 0;
    const d = this._dummy;
    for (let k = 0; k < PMAX; k++) {
      if (this.pl[k] <= 0) continue;
      this.pl[k] -= dt;
      if (this.pl[k] <= 0) { this.pmesh.setMatrixAt(k, ZERO); continue; }
      const k3 = k * 3;
      this.pv[k3 + 1] -= 14 * this.pg[k] * dt;
      this.pp[k3] += this.pv[k3] * dt; this.pp[k3 + 1] += this.pv[k3 + 1] * dt; this.pp[k3 + 2] += this.pv[k3 + 2] * dt;
      const life = this.pl[k] / this.pm[k];
      d.position.set(this.pp[k3], this.pp[k3 + 1], this.pp[k3 + 2]);
      d.rotation.set(life * 9, life * 7, 0);
      d.scale.setScalar(this.ps[k] * Math.min(1, life * 3));
      d.updateMatrix();
      this.pmesh.setMatrixAt(k, d.matrix);
      alive++;
    }
    this._pAlive = alive;
    this.pmesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------- Flashs (sphères additives) ---------- */
  _initFlashes() {
    const geo = new THREE.SphereGeometry(1, 12, 8);
    this.flashes = [];
    for (let n = 0; n < 6; n++) {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      m.visible = false;
      this.group.add(m);
      this.flashes.push({ mesh: m, t: 0, dur: 0.4, radius: 1, active: false });
    }
    this._fn = 0;
  }
  _flash(localPos, hex, radius, dur) {
    const f = this.flashes[this._fn = (this._fn + 1) % this.flashes.length];
    f.mesh.position.copy(localPos);
    f.mesh.material.color.set(hex);
    f.t = 0; f.dur = dur; f.radius = radius; f.active = true; f.mesh.visible = true;
  }
  _updateFlashes(dt) {
    for (const f of this.flashes) {
      if (!f.active) continue;
      f.t += dt;
      const u = f.t / f.dur;
      if (u >= 1) { f.active = false; f.mesh.visible = false; continue; }
      f.mesh.scale.setScalar(f.radius * (0.3 + 0.7 * Math.sqrt(u)));
      f.mesh.material.opacity = 0.7 * (1 - u);
    }
  }

  /* ---------- Effets visuels des boosters (OVNI, drone) ---------- */
  _initFx() {
    // OVNI : soucoupe + dôme + faisceau
    const ufo = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 10), new THREE.MeshStandardMaterial({ color: 0xb8c4d8, metalness: 0.6, roughness: 0.3 }));
    disc.scale.set(1.6, 0.38, 1.6);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.7, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x7fe9ff, transparent: true, opacity: 0.75, emissive: 0x2ab3d6, emissiveIntensity: 0.6 }));
    dome.position.y = 0.2;
    const beam = new THREE.Mesh(new THREE.ConeGeometry(2.2, 6, 24, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x9ff6ff, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    beam.position.y = -3;
    ufo.add(disc, dome, beam);
    ufo.visible = false;
    this.group.add(ufo);
    this.ufo = { obj: ufo, beam, disc, t: 0, dur: 1, active: false, center: new THREE.Vector3(), radius: 3 };

    // Drone à hélices
    const drone = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.3, 0.6), new THREE.MeshStandardMaterial({ color: 0x2b2f45, metalness: 0.5, roughness: 0.4 }));
    const rotor = new THREE.Group();
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0xffd166 });
    const b1 = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.05, 0.14), bladeMat);
    const b2 = b1.clone(); b2.rotation.y = Math.PI / 2;
    rotor.add(b1, b2); rotor.position.y = 0.3;
    drone.add(body, rotor);
    drone.visible = false;
    this.group.add(drone);
    this.drone = { obj: drone, rotor, t: 0, step: 0.2, active: false, cells: [] };
  }

  _updateFx(dt) {
    const u = this.ufo;
    if (u.active) {
      u.t += dt;
      const appear = Math.min(1, u.t / 0.3), leave = Math.min(1, (u.dur - u.t) / 0.3);
      u.obj.position.set(u.center.x, u.center.y + 6.5, u.center.z);
      u.obj.scale.setScalar(Math.max(0.001, Math.min(appear, leave)));
      u.disc.rotation.y += dt * 4;
      if (u.t >= u.dur) { u.active = false; u.obj.visible = false; }
    }
    const d = this.drone;
    if (d.active) {
      d.t += dt;
      const n = d.cells.length, f = Math.min(n - 1, d.t / d.step), a = Math.floor(f), b = Math.min(n - 1, a + 1);
      if (n) {
        d.obj.position.lerpVectors(d.cells[a], d.cells[b], f - a);
        d.obj.position.y += 1.6;
      }
      d.rotor.rotation.y += dt * 40;
      if (d.t > n * d.step + 0.6) { d.active = false; d.obj.visible = false; }
    }
  }

  /* ---------- Boucle de mise à jour ---------- */
  update(dt) {
    if (!this.loaded) { this._updateParticles(dt); this._updateFlashes(dt); return; }

    // Destructions différées (boosters, bombes en chaîne)
    for (let n = this.delayed.length - 1; n >= 0; n--) {
      const q = this.delayed[n];
      q.t -= dt;
      if (q.t > 0) continue;
      this.delayed.splice(n, 1);
      if (!this.type[q.i]) continue;
      if (q.mode === 'bomb') this._detonate(q.i); else this._destroy(q.i, q.style, q.center);
    }

    // Animations d'impact (pop) et de blocage (secousse)
    for (const [i, a] of this.anims) {
      if (!this.type[i]) { this.anims.delete(i); continue; }
      a.t += dt;
      const dur = a.kind === 'pop' ? 0.22 : 0.3;
      if (a.t >= dur) { this._setMatrix(i); this.anims.delete(i); continue; }
      const u = a.t / dur;
      if (a.kind === 'pop') this._setMatrix(i, 1 + 0.28 * Math.sin(Math.PI * u));
      else this._setMatrix(i, 1, Math.sin(a.t * 70) * 0.08 * (1 - u));
    }

    // Expiration de la mise en évidence
    if (this.highlight.t > 0) {
      this.highlight.t -= dt;
      if (this.highlight.t <= 0) { this.highlight.color = -1; this._refreshAllLooks(); }
    }

    this._updateParticles(dt);
    this._updateFlashes(dt);
    this._updateFx(dt);
    this._flushBuffers();

    // Sculpture entièrement détruite
    if (this.alive === 0 && !this._cleared && this.delayed.length === 0) {
      this._cleared = true;
      this.events.emit('cleared', {});
    }
  }

  /* ---------- Miniature isométrique 2D (galerie, sans WebGL) ---------- */
  /** @returns {HTMLCanvasElement} */
  static thumbnail(level, px = 256) {
    const [sx, sy, sz] = level.size;
    const cv = document.createElement('canvas');
    cv.width = cv.height = px;
    const ctx = cv.getContext('2d');
    const s = Math.min((px * 0.92) / ((sx + sz) * 0.866), (px * 0.92) / ((sx + sz) * 0.5 + sy));
    const cw = 0.866 * s, ch = 0.5 * s;
    const ox = px / 2 + ((sz - sx) * cw) / 2;
    const oy = (px - ((sx + sz) * ch + sy * s)) / 2 + sy * s;
    const P = (x, y, z) => [ox + (x - z) * cw, oy + (x + z) * ch - y * s];
    const face = (pts, fill) => {
      ctx.beginPath();
      pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 1; ctx.stroke();
    };
    const list = level.voxels.slice().sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
    for (const [x, y, z, c] of list) {
      const hex = PALETTE[((c % 8) + 8) % 8];
      face([P(x, y + 1, z), P(x + 1, y + 1, z), P(x + 1, y + 1, z + 1), P(x, y + 1, z + 1)], shade(hex, 1.15));
      face([P(x, y, z + 1), P(x + 1, y, z + 1), P(x + 1, y + 1, z + 1), P(x, y + 1, z + 1)], shade(hex, 0.9));
      face([P(x + 1, y, z), P(x + 1, y, z + 1), P(x + 1, y + 1, z + 1), P(x + 1, y + 1, z)], shade(hex, 0.68));
    }
    return cv;
  }
}
