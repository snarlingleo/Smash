/* =====================================================
   CannonManager : canons, rampe de tir, projectiles, fusion, Fever
   - Colonnes de canons (LatheGeometry) attachées à la caméra : positions calquées sur le DOM
   - Seul le canon de tête est actif ; les suivants sont noirs (mystères)
   - Rampe : 5 slots + 1 déblocable ; tirs automatiques en rafale (trajectoires de Bézier)
   - Fusion par 3 en Super-Canon ; jauge Fever (cadence x2 pendant 5 s)
   Format des colonnes : [[{c:couleur, n:munitions}, ...], ...] (le premier = canon de tête)
   ===================================================== */
import * as THREE from 'three';
import { PALETTE, Emitter, drawSymbol } from './VoxelGrid.js';

const D = 12;                 // profondeur des canons devant la caméra
const SLOT_MAX = 6;
const BURST = 3;
const FEVER_TIME = 5;
const CANNON_W = 1.16;        // largeur géométrique d'un canon (unités locales)

/* ---------- Géométries partagées ---------- */
const GEO = (() => {
  const pts = [[0, 0], [0.42, 0], [0.46, 0.06], [0.4, 0.25], [0.3, 0.45], [0.27, 0.9], [0.33, 0.95], [0.33, 1.05], [0.27, 1.08], [0, 1.08]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  return {
    base: new THREE.CylinderGeometry(0.52, 0.58, 0.26, 24),
    barrel: new THREE.LatheGeometry(pts, 20),
    flash: new THREE.SphereGeometry(0.3, 8, 6),
    ring: new THREE.TorusGeometry(0.38, 0.06, 8, 24),
    halo: new THREE.TorusGeometry(0.78, 0.05, 8, 32),
    plane: new THREE.PlaneGeometry(0.55, 0.55),
    bullet: new THREE.SphereGeometry(1, 10, 8)
  };
})();

export class CannonManager {
  /**
   * @param {{sceneManager:object, voxelGrid:object, audio?:object}} deps
   */
  constructor({ sceneManager, voxelGrid, audio = null }) {
    this.sm = sceneManager;
    this.grid = voxelGrid;
    this.audio = audio;
    this.events = new Emitter();   // 'place','merge','spent','combo','fever','defeat','noslot','haptic','destroy'

    // Racine attachée à la caméra : les canons gardent une position écran fixe
    this.root = new THREE.Group();
    this.root.position.z = -D;
    this.sm.camera.add(this.root);

    // Matériaux partagés
    this.mats = {
      color: PALETTE.map((hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.4, metalness: 0.25, side: THREE.DoubleSide })),
      mystery: new THREE.MeshStandardMaterial({ color: 0x0b0b12, roughness: 0.6, metalness: 0.3, side: THREE.DoubleSide }),
      dark: new THREE.MeshStandardMaterial({ color: 0x2b2f45, roughness: 0.5, metalness: 0.5 }),
      gold: new THREE.MeshStandardMaterial({ color: 0xffc83d, roughness: 0.3, metalness: 0.8 }),
      flash: new THREE.MeshBasicMaterial({ color: 0xfff2a8, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }),
      halo: new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.9 }),
      bullet: PALETTE.map((hex) => new THREE.MeshBasicMaterial({ color: hex })),
      symbol: PALETTE.map((_, i) => this._symbolMaterial(i))
    };

    this.columns = [];
    this.slots = new Array(SLOT_MAX).fill(null);
    this.extraSlot = false;
    this.colorblind = false;
    this.active = false;
    this.nextId = 1;
    this.bullets = [];
    this.bulletPool = [];
    this.dying = [];
    this.merging = null;
    this.stuckT = 0;
    this.combo = { n: 0, t: 0 };
    this.fever = { value: 0, active: false, left: 0, idle: 0 };
    this.slotRects = [];
    this.colInfo = [];
    this.unit = 0.01; this.W = 1; this.H = 1;

    this._p0 = new THREE.Vector3(); this._p2 = new THREE.Vector3(); this._pc = new THREE.Vector3();

    // Événements de la sculpture → sons, secousses, combos
    const g = this.grid.events;
    g.on('destroy', (info) => this._onCubeDestroyed(info));
    g.on('bomb', () => { this.audio?.bomb(); this.sm.shake(1, 0.45); this.events.emit('haptic', [40, 30, 60]); });
    g.on('ice', () => { this.audio?.crack(); this.sm.shake(0.12, 0.12); });
    g.on('chameleon', () => this.audio?.chameleon());
    g.on('blocked', () => this.audio?.blocked());
    g.on('unlock', () => this.audio?.unlock_());

    this.sm.events.on('resize', () => this.relayout());
  }

  /* ---------- Fabrication ---------- */
  _symbolMaterial(i) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    drawSymbol(cv.getContext('2d'), i, 64, 64, 46, 'rgba(15,15,25,.92)', '#fff');
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  }

  _buildCannon(color, ammo) {
    const root = new THREE.Group();
    const base = new THREE.Mesh(GEO.base, this.mats.dark);
    base.position.y = -0.18;
    const tilt = new THREE.Group();            // le canon pointe vers le fond de l'écran
    tilt.rotation.x = -0.93;
    tilt.position.y = -0.02;
    const barrel = new THREE.Group();          // groupe animé par le recul
    const body = new THREE.Mesh(GEO.barrel, this.mats.color[color]);
    const muzzle = new THREE.Object3D();
    muzzle.position.y = 1.12;
    const flash = new THREE.Mesh(GEO.flash, this.mats.flash);
    flash.position.y = 1.15; flash.scale.setScalar(0.0001);
    const ring = new THREE.Mesh(GEO.ring, this.mats.gold);
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.55; ring.visible = false;
    barrel.add(body, muzzle, flash, ring);
    tilt.add(barrel);
    const halo = new THREE.Mesh(GEO.halo, this.mats.halo);
    halo.position.set(0, 0.3, 0.1); halo.visible = false;
    const symbol = new THREE.Mesh(GEO.plane, this.mats.symbol[color]);
    symbol.position.set(0, -0.02, 0.6); symbol.visible = false;
    root.add(base, tilt, halo, symbol);
    root.visible = false;
    this.root.add(root);

    return {
      id: this.nextId++, color, ammo, maxAmmo: ammo, isSuper: false, mystery: false,
      root, body, barrel, muzzle, flash, ring, halo, symbol,
      loc: null, arrived: false, removing: false, mergeTo: null,
      tx: 0, ty: 0, tsize: 40, px: 0, py: 0, psize: 40, ready: false,
      cd: 0, burstLeft: BURST, recoil: 0, flashT: 0, waiting: false, inflight: 0, pop: 0, highlightT: 0
    };
  }

  _setMystery(c, mystery) {
    c.mystery = mystery;
    c.body.material = mystery ? this.mats.mystery : this.mats.color[c.color];
    c.symbol.visible = this.colorblind && !mystery;
  }

  /* ---------- Chargement d'un niveau ---------- */
  /** @param {Array<Array<{c:number,n:number}>>} data */
  setColumns(data) {
    this._resetAll();
    this.columns = data.map((col) => col.map((d) => this._buildCannon(d.c, d.n)));
    this.columns.forEach((col, ci) => col.forEach((c, r) => {
      c.loc = { type: 'col', col: ci, rank: r };
      this._setMystery(c, r > 0);
    }));
    this.relayout(true);
  }

  _resetAll() {
    for (const b of this.bullets) { b.mesh.visible = false; this.bulletPool.push(b.mesh); }
    this.bullets.length = 0;
    this.forEachCannon((c) => c.root.removeFromParent());
    for (const d of this.dying) d.c.root.removeFromParent();
    this.dying.length = 0;
    this.columns = [];
    this.slots.fill(null);
    this.merging = null;
    this.stuckT = 0;
    this.combo.n = 0; this.combo.t = 0;
    this.fever.value = 0; this.fever.active = false; this.fever.left = 0; this.fever.idle = 0;
  }

  forEachCannon(fn) {
    for (const col of this.columns) for (const c of col) fn(c);
    for (const c of this.slots) if (c) fn(c);
  }

  setActive(v) { this.active = !!v; if (v) this.stuckT = 0; }
  setColorblind(v) {
    this.colorblind = !!v;
    this.forEachCannon((c) => { c.symbol.visible = this.colorblind && !c.mystery; });
  }
  /** Débloque le 6e slot de la rampe. */
  unlockExtraSlot() { this.extraSlot = true; this.relayout(); }
  setExtraSlot(v) { this.extraSlot = !!v; this.relayout(); }

  _slotCount() { return this.extraSlot ? 6 : 5; }
  _freeSlot() {
    for (let i = 0; i < this._slotCount(); i++) if (!this.slots[i]) return i;
    return -1;
  }

  /* ---------- Placement : positions calquées sur le DOM ---------- */
  /** Recalcule les positions écran des colonnes et des slots (à appeler à l'affichage du jeu). */
  relayout(snap = false) {
    this.W = window.innerWidth; this.H = window.innerHeight;
    this.unit = (2 * this.sm.tanH * D) / this.H;           // unités monde par pixel à la profondeur D
    const slots = [...document.querySelectorAll('#ramp .slot')];
    this.slotRects = slots.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: Math.min(r.width, r.height), w: r.width };
    });
    const ramp = document.getElementById('ramp');
    const rr = ramp ? ramp.getBoundingClientRect() : { top: this.H * 0.72 };
    const app = document.getElementById('app');
    const ar = app ? app.getBoundingClientRect() : { left: 0, width: this.W };
    const n = Math.max(1, this.columns.length);
    const colW = ar.width / n;
    const size = Math.min(colW * 0.72, 78);
    this.colInfo = Array.from({ length: n }, (_, i) => ({ x: ar.left + colW * (i + 0.5), y: rr.top - size * 0.95 - 14, size, w: colW }));
    this._applyTargets(snap);
  }

  _applyTargets(snap = false) {
    this.columns.forEach((col, ci) => {
      const info = this.colInfo[ci];
      if (!info) return;
      col.forEach((c, r) => {
        c.loc = { type: 'col', col: ci, rank: r };
        c.tx = info.x; c.ty = info.y - r * info.size * 0.34;
        c.tsize = info.size * Math.pow(0.88, r);
        c.root.visible = r <= 3;
        c.root.position.z = -r * 0.5;
      });
    });
    this.slots.forEach((c, si) => {
      const r = this.slotRects[si];
      if (!c || !r || c.mergeTo) return;
      c.tx = r.x; c.ty = r.y; c.tsize = r.size * 0.95 * (c.isSuper ? 1.15 : 1);
      c.root.visible = true;
    });
    if (snap) this.forEachCannon((c) => { c.px = c.tx; c.py = c.ty; c.psize = c.tsize; c.ready = true; this._placeMesh(c, 0); });
  }

  _placeMesh(c, time) {
    const u = this.unit;
    c.root.position.x = (c.px - this.W / 2) * u;
    c.root.position.y = (this.H / 2 - c.py) * u;
    const wait = c.waiting ? 1 + 0.05 * Math.sin(time * 6) : 1;
    const hl = c.highlightT > 0 ? 1 + 0.08 * Math.sin(time * 10) : 1;
    c.root.scale.setScalar((c.psize * u / CANNON_W) * wait * hl * (1 + 0.4 * c.pop));
  }

  /* ---------- Interaction ---------- */
  /** Retourne l'indice de colonne touché aux coordonnées écran (ou -1). */
  pickColumn(x, y) {
    for (let ci = 0; ci < this.columns.length; ci++) {
      const info = this.colInfo[ci];
      if (!info || !this.columns[ci].length) continue;
      if (Math.abs(x - info.x) < info.w / 2 && y > info.y - info.size * 1.1 && y < info.y + info.size * 0.9) return ci;
    }
    return -1;
  }

  /** Tap écran : joue la colonne touchée. */
  tap(x, y) {
    const ci = this.pickColumn(x, y);
    return ci >= 0 ? this.playColumn(ci) : false;
  }

  /** Envoie le canon de tête d'une colonne sur le premier slot libre. */
  playColumn(ci) {
    if (!this.active) return false;
    const col = this.columns[ci];
    if (!col || !col.length) return false;
    const slot = this._freeSlot();
    if (slot < 0) { this.audio?.error(); this.events.emit('noslot', {}); return false; }
    const c = col.shift();
    this.slots[slot] = c;
    c.loc = { type: 'slot', slot };
    c.arrived = false; c.cd = 0.15; c.burstLeft = BURST; c.root.position.z = 0;
    this._setMystery(c, false);
    const nf = col[0];
    if (nf) { this._setMystery(nf, false); nf.pop = 1; }   // révélation de la couleur du suivant
    this._applyTargets();
    this.audio?.place();
    this.events.emit('place', { color: c.color });
    return true;
  }

  /* ---------- Boosters liés aux canons ---------- */
  /** Booster Ressort : mélange les canons des colonnes (en conservant la longueur de chaque colonne). */
  shuffleColumns() {
    const all = this.columns.flat();
    if (all.length < 2) return false;
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [all[i], all[j]] = [all[j], all[i]];
    }
    let k = 0;
    this.columns = this.columns.map((col) => col.map(() => all[k++]));
    this.columns.forEach((col) => col.forEach((c, r) => { this._setMystery(c, r > 0); c.pop = 0.6; }));
    this._applyTargets();
    return true;
  }

  /** Loupe tactique : renvoie l'indice de la meilleure colonne à jouer et la met en évidence. */
  hint() {
    let best = -1, bs = -Infinity;
    this.columns.forEach((col, ci) => {
      const f = col[0];
      if (!f) return;
      const targets = this.grid.countTargets(f.color);
      let s = targets > 0 ? Math.min(targets, 24) : -50;
      const same = this.slots.filter((c) => c && !c.isSuper && !c.removing && c.color === f.color).length;
      if (same === 2) s += 60; else if (same === 1) s += 6;     // priorité à la fusion
      if (f.ammo >= this.grid.remainingNeed(f.color)) s += 12;
      if (this._freeSlot() < 0 && same !== 2) s -= 100;
      if (s > bs) { bs = s; best = ci; }
    });
    if (best >= 0) {
      const f = this.columns[best][0];
      f.highlightT = 4;
      this.grid.highlightColor(f.color, 4);
    }
    return best;
  }

  /* ---------- Fusion par 3 ---------- */
  _checkMerge() {
    if (this.merging) return;
    const byColor = new Map();
    for (const c of this.slots) {
      if (!c || !c.arrived || c.isSuper || c.removing) continue;
      if (!byColor.has(c.color)) byColor.set(c.color, []);
      byColor.get(c.color).push(c);
    }
    for (const [, list] of byColor) {
      if (list.length < 3) continue;
      const three = list.slice(0, 3);
      const dest = three[0];
      const others = three.slice(1);
      others.forEach((o) => { o.mergeTo = dest; o.tx = dest.tx; o.ty = dest.ty; });
      this.merging = { dest, others, t: 0.28 };
      return;
    }
  }

  _updateMerge(dt) {
    this._checkMerge();
    const m = this.merging;
    if (!m) return;
    m.t -= dt;
    if (m.t > 0) return;
    const { dest, others } = m;
    let ammo = dest.ammo;
    for (const o of others) {
      ammo += o.ammo;
      dest.inflight += o.inflight;
      for (const b of this.bullets) if (b.c === o) b.c = dest;     // les tirs en vol sont rattachés au Super-Canon
      this.slots[o.loc.slot] = null;
      o.root.removeFromParent();
    }
    dest.ammo = ammo; dest.maxAmmo = ammo;
    dest.isSuper = true; dest.ring.visible = true;
    dest.tsize *= 1.15; dest.pop = 1.2; dest.burstLeft = 5; dest.cd = 0.1;
    this.merging = null;
    this.audio?.merge();
    this.events.emit('merge', { color: dest.color, ammo, slot: dest.loc.slot });
    this.events.emit('haptic', [20, 20, 20]);
    this._applyTargets();
  }

  /* ---------- Tir ---------- */
  _updateShooting(dt) {
    const mul = this.fever.active ? 2 : 1;
    for (let s = 0; s < this.slots.length; s++) {
      const c = this.slots[s];
      if (!c || c.removing || !c.arrived || c.mergeTo) continue;
      if (this.merging && this.merging.dest === c) continue;

      if (c.ammo <= 0) { if (c.inflight === 0) this._retire(c, 'empty'); continue; }
      // Plus aucun cube de cette couleur à détruire : le canon libère son slot
      if (this.grid.remainingNeed(c.color) <= 0 && c.inflight === 0) { this._retire(c, 'useless'); continue; }

      c.cd -= dt * mul;
      if (c.cd > 0) continue;

      let fired = false;
      const shots = c.isSuper ? 2 : 1;
      for (let n = 0; n < shots && c.ammo > 0; n++) {
        c.muzzle.getWorldPosition(this._p0);
        const target = this.grid.findTarget(c.color, this._p0);
        if (target < 0) break;
        this._fire(c, target);
        fired = true;
      }
      if (!fired) { c.waiting = true; c.cd = 0.12; continue; }   // en attente : pulse discrètement
      c.waiting = false;
      c.burstLeft--;
      c.cd = c.burstLeft > 0 ? 0.085 : 0.38;
      if (c.burstLeft <= 0) c.burstLeft = c.isSuper ? 5 : BURST;
    }
  }

  _fire(c, target) {
    c.ammo--; c.inflight++; c.recoil = 1; c.flashT = 1;
    this.grid.reserve(target);
    c.muzzle.getWorldPosition(this._p0);
    this.grid.worldPos(target, this._p2);
    let mesh = this.bulletPool.pop();
    if (!mesh) { mesh = new THREE.Mesh(GEO.bullet, this.mats.bullet[c.color]); this.sm.scene.add(mesh); }
    mesh.material = this.mats.bullet[c.color];
    mesh.visible = true;
    const dist = this._p0.distanceTo(this._p2);
    this.bullets.push({
      mesh, c, target, color: c.color, t: 0, dur: 0.38 + dist * 0.004,
      p0: this._p0.clone(), side: (Math.random() < 0.5 ? -1 : 1) * (0.1 + Math.random() * 0.12),
      size: c.isSuper ? 0.42 : 0.28, dist
    });
    this.audio?.shoot();
  }

  _updateBullets(dt) {
    const p2 = this._p2, pc = this._pc;
    for (let n = this.bullets.length - 1; n >= 0; n--) {
      const b = this.bullets[n];
      b.t += dt / b.dur;
      const t = Math.min(1, b.t);
      this.grid.worldPos(b.target, p2);                       // la cible suit la rotation de la sculpture
      pc.set((b.p0.x + p2.x) / 2 + b.side * b.dist, (b.p0.y + p2.y) / 2 + b.dist * 0.22, (b.p0.z + p2.z) / 2);
      const u = 1 - t;
      b.mesh.position.set(
        u * u * b.p0.x + 2 * u * t * pc.x + t * t * p2.x,
        u * u * b.p0.y + 2 * u * t * pc.y + t * t * p2.y,
        u * u * b.p0.z + 2 * u * t * pc.z + t * t * p2.z);
      b.mesh.scale.setScalar(b.size * (0.85 + 0.3 * Math.sin(Math.PI * t)));
      if (b.t >= 1) {
        this._impact(b);
        b.mesh.visible = false;
        this.bulletPool.push(b.mesh);
        this.bullets.splice(n, 1);
      }
    }
  }

  _impact(b) {
    const g = this.grid;
    b.c.inflight = Math.max(0, b.c.inflight - 1);
    g.release(b.target);
    const res = g.hit(b.target, b.color);
    switch (res.result) {
      case 'miss':
      case 'blocked':
        b.c.ammo++;                                            // cible disparue ou changée : munition remboursée
        break;
      case 'crack': case 'change':
        this.events.emit('haptic', 8);
        break;
      default:
        this.events.emit('haptic', 6);
        break;
    }
  }

  /* ---------- Destruction, combo, Fever ---------- */
  _onCubeDestroyed(info) {
    this.combo.n++; this.combo.t = 1.3;
    this.audio?.destroy(this.combo.n);
    if (this.combo.n >= 2) this.events.emit('combo', { n: this.combo.n });
    const f = this.fever;
    f.idle = 0;
    if (!f.active) {
      f.value = Math.min(1, f.value + 0.035 + Math.min(this.combo.n, 10) * 0.004);
      if (f.value >= 1) {
        f.active = true; f.left = FEVER_TIME;
        this.audio?.fever();
        this.events.emit('fever', { active: true });
      }
    }
    this.events.emit('destroy', info);
  }

  _updateMeta(dt) {
    if (this.combo.t > 0) { this.combo.t -= dt; if (this.combo.t <= 0) this.combo.n = 0; }
    const f = this.fever;
    if (f.active) {
      f.left -= dt;
      f.value = Math.max(0, f.left / FEVER_TIME);
      if (f.left <= 0) { f.active = false; f.value = 0; this.events.emit('fever', { active: false }); }
    } else {
      f.idle += dt;
      if (f.idle > 2 && f.value > 0) f.value = Math.max(0, f.value - 0.05 * dt);
    }
  }

  /** État de lecture pour le HUD. */
  getState() {
    return { fever: this.fever.value, feverActive: this.fever.active, combo: this.combo.n };
  }

  /* ---------- Retrait de canons ---------- */
  _retire(c, reason) {
    if (c.removing) return;
    c.removing = true;
    if (c.loc && c.loc.type === 'slot') this.slots[c.loc.slot] = null;
    this.dying.push({ c, t: 0 });
    this.events.emit('spent', { color: c.color, reason });
  }

  _updateDying(dt) {
    for (let n = this.dying.length - 1; n >= 0; n--) {
      const d = this.dying[n];
      d.t += dt;
      const s = Math.max(0.0001, 1 - d.t / 0.2);
      d.c.root.scale.multiplyScalar(s);
      if (d.t >= 0.2) { d.c.root.removeFromParent(); this.dying.splice(n, 1); }
    }
  }

  /* ---------- Fin de partie : rampe bloquée ---------- */
  _checkEnd(dt) {
    if (!this.active || !this.grid.loaded || this.grid.alive === 0) { this.stuckT = 0; return; }
    const playable = this._freeSlot() >= 0 && this.columns.some((col) => col.length > 0);
    if (playable) { this.stuckT = 0; return; }
    let busy = this.bullets.length > 0 || !!this.merging || this.dying.length > 0 || this.grid.delayed.length > 0;
    if (!busy) {
      for (const c of this.slots) {
        if (!c) continue;
        if (c.inflight > 0 || !c.arrived || c.removing) { busy = true; break; }
        if (c.ammo > 0 && this.grid.countTargets(c.color) > 0) { busy = true; break; }   // ce canon peut encore tirer
      }
    }
    if (busy) { this.stuckT = 0; return; }
    this.stuckT += dt;
    if (this.stuckT > 0.9) {
      this.active = false;
      this.audio?.defeat();
      this.events.emit('defeat', {});
    }
  }

  /* ---------- Animation visuelle ---------- */
  _animateCannons(dt, time) {
    const k = 1 - Math.exp(-14 * dt);
    this.forEachCannon((c) => {
      c.px += (c.tx - c.px) * k;
      c.py += (c.ty - c.py) * k;
      c.psize += (c.tsize - c.psize) * k;
      c.arrived = Math.hypot(c.tx - c.px, c.ty - c.py) < 3 && Math.abs(c.tsize - c.psize) < 3;
      c.recoil = Math.max(0, c.recoil - dt * 9);
      c.flashT = Math.max(0, c.flashT - dt * 14);
      c.pop = Math.max(0, c.pop - dt * 4);
      c.barrel.position.y = -c.recoil * 0.15;
      c.flash.scale.setScalar(Math.max(0.0001, c.flashT));
      c.highlightT = Math.max(0, c.highlightT - dt);
      c.halo.visible = c.highlightT > 0;
      this._placeMesh(c, time);
    });
  }

  /* ---------- Libellés de munitions (positions écran pour le HUD) ---------- */
  /**
   * @returns {Array<{id:number,x:number,y:number,text:string,color:string,symbol:number,slot:boolean,super:boolean,waiting:boolean}>}
   */
  getLabels() {
    const out = [];
    for (const col of this.columns) {
      const c = col[0];
      if (c) out.push({ id: c.id, x: c.px, y: c.py - c.psize * 0.72, text: String(c.ammo), color: PALETTE[c.color], symbol: c.color, slot: false, super: false, waiting: false });
    }
    for (const c of this.slots) {
      if (c && !c.removing && !c.mergeTo) out.push({ id: c.id, x: c.px, y: c.py - c.psize * 0.72, text: String(c.ammo), color: PALETTE[c.color], symbol: c.color, slot: true, super: c.isSuper, waiting: c.waiting });
    }
    return out;
  }

  /** État de chaque slot de la rampe (pour décorer les éléments DOM). */
  getSlotStates() {
    return this.slots.map((c) => (c && !c.removing ? { filled: true, color: PALETTE[c.color], ammo: c.ammo, waiting: c.waiting, super: c.isSuper } : { filled: false }));
  }

  /** Munitions totales restantes (colonnes + rampe), utile au HUD et aux tests d'équilibrage. */
  totalAmmo() {
    let n = 0;
    this.forEachCannon((c) => { n += c.ammo; });
    return n;
  }

  /* ---------- Boucle principale ---------- */
  update(dt, time = performance.now() / 1000) {
    this._animateCannons(dt, time);
    this._updateMeta(dt);
    if (this.active) { this._updateShooting(dt); this._updateMerge(dt); }
    this._updateBullets(dt);
    this._updateDying(dt);
    this._checkEnd(dt);
  }

  dispose() {
    this._resetAll();
    this.root.removeFromParent();
  }
}
