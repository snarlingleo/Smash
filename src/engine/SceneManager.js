/* =====================================================
   SceneManager : scène Three.js, caméra, lumières, thèmes, input tactile
   - Hiérarchie : scene > anchor (décalage/secousse) > stage (yaw/pitch) > sculpture
   - Caméra fixe ; les canons y sont attachés (cf. CannonManager)
   - Rotation tactile avec inertie, screen shake, thèmes saisonniers
   - Adaptation automatique du pixelRatio selon les FPS
   ===================================================== */
import * as THREE from 'three';
import { Emitter } from './VoxelGrid.js';

const THEMES = {
  studio: { hemiSky: 0xffffff, hemiGround: 0x7f86a8, hemi: 1.15, key: 0xffffff, keyI: 1.5, fill: 0xbfd0ff, fillI: 0.45, pedestal: 0x4a4f78, pedEmissive: 0x000000, snow: false, grid: false, floor: true },
  winter: { hemiSky: 0xe3f4ff, hemiGround: 0x7aa0c8, hemi: 1.3, key: 0xfff1dc, keyI: 1.4, fill: 0xa8d0ff, fillI: 0.6, pedestal: 0xeaf6ff, pedEmissive: 0x000000, snow: true, grid: false, floor: true },
  neon: { hemiSky: 0x8a7bff, hemiGround: 0x1a0b3a, hemi: 0.95, key: 0x9ffcff, keyI: 1.3, fill: 0xf72585, fillI: 1.0, pedestal: 0x120a2a, pedEmissive: 0x00f5d4, snow: false, grid: true, floor: false }
};

/** Réglages de cadrage selon l'écran affiché. shift = décalage vertical (NDC), fit = marge de cadrage. */
const VIEWS = {
  home: { shift: 0.10, fit: 1.08, pitch: 0.38, auto: 0.45 },
  game: { shift: 0.27, fit: 1.25, pitch: 0.50, auto: 0 },
  gallery: { shift: 0.08, fit: 1.08, pitch: 0.35, auto: 0.5 },
  editor: { shift: 0.0, fit: 1.4, pitch: 0.4, auto: 0 }
};

export class SceneManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.events = new Emitter();   // 'tap' {x,y} | 'resize' {w,h} | 'dragstart' | 'dragend'
    this.mode = 'home';
    this.themeName = 'studio';
    this.radius = 7;

    // --- Rendu ---
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setClearColor(0x000000, 0);
    this.maxDpr = Math.min(window.devicePixelRatio || 1, 2);
    this.minDpr = 0.6;
    this.dpr = Math.min(this.maxDpr, 1.75);
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', () => this.events.emit('contextrestored', {}));

    // --- Scène / caméra ---
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
    this.scene.add(this.camera);               // nécessaire pour afficher les enfants de la caméra (canons)
    this.tanH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));

    // --- Lumières (sans ombres portées : coût minimal) ---
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x7f86a8, 1.1);
    this.key = new THREE.DirectionalLight(0xffffff, 1.5);
    this.key.position.set(6, 12, 10);
    this.fill = new THREE.DirectionalLight(0xbfd0ff, 0.45);
    this.fill.position.set(-8, 3, -6);
    this.scene.add(this.hemi, this.key, this.fill);

    // --- Hiérarchie ---
    this.anchor = new THREE.Group();
    this.stage = new THREE.Group();
    this.stage.rotation.order = 'XYZ';         // yaw local puis pitch écran
    this.sculpture = new THREE.Group();        // parent du VoxelGrid
    this.scene.add(this.anchor);
    this.anchor.add(this.stage);
    this.stage.add(this.sculpture);

    this._buildPedestal();
    this._buildSnow();

    // --- État de vue ---
    this.yaw = 0.6; this.pitch = 0.38; this.pitchTarget = 0.38;
    this.yawVel = 0;
    this.autoRotate = 0.45;
    this.rotateEnabled = true;
    this.curDist = 45; this.targetDist = 45;
    this.curShift = 0.1; this.targetShift = 0.1;
    this.shakeT = 0; this.shakeDur = 0.3; this.shakeI = 0;
    this._shakeOff = new THREE.Vector3();

    // --- Perf ---
    this.fps = 60; this._fpsAcc = 0; this._frames = 0; this._good = 0; this._warm = 2;

    this._ptr = null;
    this._bindInput();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 200));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this.resize());

    this.setTheme('studio');
    this.resize();
  }

  /** Thème saisonnier : « winter » du 1er décembre au 6 janvier, sinon null. */
  static seasonalTheme(date = new Date()) {
    const m = date.getMonth(), d = date.getDate();
    return (m === 11 || (m === 0 && d <= 6)) ? 'winter' : null;
  }

  /* ---------- Piédestal, sol, grille néon, neige ---------- */
  _buildPedestal() {
    this.pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1.08, 1, 48),
      new THREE.MeshStandardMaterial({ color: 0x4a4f78, roughness: 0.5, metalness: 0.2 }));
    this.stage.add(this.pedestal);

    // Disque d'ombre douce (studio / hiver)
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const ctx = cv.getContext('2d');
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, 'rgba(0,0,0,.55)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(cv);
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(1, 40),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    this.floor.rotation.x = -Math.PI / 2;
    this.stage.add(this.floor);

    this.grid = new THREE.GridHelper(60, 30, 0x00f5d4, 0xf72585);
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.35;
    this.stage.add(this.grid);
    this.setPedestal(5, -6);
  }

  /** Positionne le piédestal sous la sculpture. */
  setPedestal(radius, bottomY) {
    this.pedestal.scale.set(radius, 0.7, radius);
    this.pedestal.position.y = bottomY - 0.35 - 0.05;
    this.floor.scale.setScalar(radius * 2.2);
    this.floor.position.y = bottomY - 0.8;
    this.grid.position.y = bottomY - 0.8;
  }

  _buildSnow() {
    const N = 260;
    this._snowPos = new Float32Array(N * 3);
    this._snowSpd = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      this._snowPos[i * 3] = (Math.random() - 0.5) * 30;
      this._snowPos[i * 3 + 1] = Math.random() * 32 - 14;
      this._snowPos[i * 3 + 2] = (Math.random() - 0.5) * 30;
      this._snowSpd[i] = 1.2 + Math.random() * 1.6;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this._snowPos, 3));
    this.snow = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.25, transparent: true, opacity: 0.85, depthWrite: false }));
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    this.anchor.add(this.snow);
  }

  /* ---------- Thèmes ---------- */
  setTheme(name) {
    const t = THEMES[name] || THEMES.studio;
    this.themeName = THEMES[name] ? name : 'studio';
    this.hemi.color.set(t.hemiSky); this.hemi.groundColor.set(t.hemiGround); this.hemi.intensity = t.hemi;
    this.key.color.set(t.key); this.key.intensity = t.keyI;
    this.fill.color.set(t.fill); this.fill.intensity = t.fillI;
    this.pedestal.material.color.set(t.pedestal);
    this.pedestal.material.emissive.set(t.pedEmissive);
    this.pedestal.material.emissiveIntensity = t.grid ? 0.35 : 0;
    this.snow.visible = t.snow;
    this.grid.visible = t.grid;
    this.floor.visible = t.floor;
    this.events.emit('theme', { name: this.themeName });
  }

  /* ---------- Vue / cadrage ---------- */
  /** @param {'home'|'game'|'gallery'|'editor'} mode */
  setView(mode) {
    this.mode = VIEWS[mode] ? mode : 'home';
    const v = VIEWS[this.mode];
    this.autoRotate = v.auto;
    this.pitchTarget = v.pitch;
    this._applyView(false);
  }

  /** Rayon de la sphère englobante de la sculpture (pour le cadrage). */
  setSculptureRadius(r) { this.radius = r; this._applyView(false); }

  /** Réinitialise la rotation (utile au début d'un niveau). */
  snapRotation(yaw = 0.5, pitch = null) {
    this.yaw = yaw; this.yawVel = 0;
    if (pitch !== null) { this.pitch = pitch; this.pitchTarget = pitch; }
  }

  setRotateEnabled(v) { this.rotateEnabled = !!v; }

  _applyView(snap) {
    const v = VIEWS[this.mode];
    const asp = Math.min(this.camera.aspect, 0.62);        // conserve un cadrage portrait sur grand écran
    this.targetDist = (this.radius * v.fit) / (this.tanH * asp);
    this.targetShift = v.shift;
    if (snap) { this.curDist = this.targetDist; this.curShift = this.targetShift; }
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.w = w; this.h = h;
    this._applyView(true);
    this.events.emit('resize', { w, h });
  }

  /* ---------- Secousse d'écran ---------- */
  shake(intensity = 0.5, duration = 0.3) {
    this.shakeI = Math.max(this.shakeI * (this.shakeT > 0 ? 1 : 0), intensity);
    this.shakeDur = duration; this.shakeT = duration;
  }

  /* ---------- Entrées tactiles : rotation avec inertie + détection du tap ---------- */
  _bindInput() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (this._ptr) return;
      this._ptr = { id: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY, lt: performance.now(), t0: performance.now(), moved: false };
      try { c.setPointerCapture(e.pointerId); } catch (_) { /* ignoré */ }
    });
    c.addEventListener('pointermove', (e) => {
      const p = this._ptr;
      if (!p || p.id !== e.pointerId) return;
      const now = performance.now();
      if (!p.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 8) { p.moved = true; this.events.emit('dragstart', {}); }
      if (p.moved && this.rotateEnabled) {
        const dx = e.clientX - p.lx, dy = e.clientY - p.ly;
        const dts = Math.max(0.008, (now - p.lt) / 1000);
        this.yaw += dx * 0.0085;
        this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.005, -0.15, 1.15);
        this.pitchTarget = this.pitch;
        this.yawVel = THREE.MathUtils.lerp(this.yawVel, THREE.MathUtils.clamp(dx * 0.0085 / dts, -7, 7), 0.5);
      }
      p.lx = e.clientX; p.ly = e.clientY; p.lt = now;
    });
    const end = (e) => {
      const p = this._ptr;
      if (!p || p.id !== e.pointerId) return;
      const now = performance.now();
      if (!p.moved && now - p.t0 < 400) this.events.emit('tap', { x: e.clientX, y: e.clientY });
      if (now - p.lt > 90) this.yawVel = 0;      // doigt immobile avant relâchement : pas d'inertie
      if (p.moved) this.events.emit('dragend', {});
      this._ptr = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  /* ---------- Mise à jour (dt déjà multiplié par le mode 2x) ---------- */
  update(dt) {
    const k = 1 - Math.exp(-6 * dt);
    this.curDist += (this.targetDist - this.curDist) * k;
    this.curShift += (this.targetShift - this.curShift) * k;
    this.camera.position.set(0, 0, this.curDist);

    // Rotation : inertie + rotation automatique
    const dragging = this._ptr && this._ptr.moved;
    if (!dragging) {
      this.yaw += (this.yawVel + this.autoRotate) * dt;
      this.yawVel *= Math.exp(-3.2 * dt);
      this.pitch += (this.pitchTarget - this.pitch) * (1 - Math.exp(-3 * dt));
    }
    this.stage.rotation.set(this.pitch, this.yaw, 0);

    // Secousse
    if (this.shakeT > 0) {
      this.shakeT = Math.max(0, this.shakeT - dt);
      const a = this.shakeI * (this.shakeT / this.shakeDur) * 0.9;
      this._shakeOff.set((Math.random() - 0.5) * a, (Math.random() - 0.5) * a, 0);
      if (this.shakeT === 0) this.shakeI = 0;
    } else this._shakeOff.set(0, 0, 0);
    this.anchor.position.set(this._shakeOff.x, this.curShift * this.tanH * this.curDist + this._shakeOff.y, 0);

    // Neige
    if (this.snow.visible) {
      const p = this._snowPos;
      for (let i = 0; i < this._snowSpd.length; i++) {
        p[i * 3 + 1] -= this._snowSpd[i] * dt;
        p[i * 3] += Math.sin((p[i * 3 + 1] + i) * 0.7) * 0.35 * dt;
        if (p[i * 3 + 1] < -14) p[i * 3 + 1] = 18;
      }
      this.snow.geometry.attributes.position.needsUpdate = true;
    }
  }

  /** Rendu + adaptation du pixelRatio (realDt = temps réel non multiplié). */
  render(realDt) {
    this.renderer.render(this.scene, this.camera);
    this._perf(realDt);
  }

  _perf(dt) {
    if (dt > 0.25) return;                       // onglet en arrière-plan / pause : mesure ignorée
    this._fpsAcc += dt; this._frames++;
    if (this._fpsAcc < 1) return;
    this.fps = this._frames / this._fpsAcc;
    this._fpsAcc = 0; this._frames = 0;
    if (this._warm > 0) { this._warm--; return; }  // période de chauffe (compilation des shaders)
    if (this.fps < 48 && this.dpr > this.minDpr) {
      this.dpr = Math.max(this.minDpr, this.dpr - 0.15);
      this._good = 0; this.resize();
    } else if (this.fps >= 58) {
      if (++this._good >= 4 && this.dpr < this.maxDpr) {
        this.dpr = Math.min(this.maxDpr, this.dpr + 0.1);
        this._good = 0; this.resize();
      }
    } else this._good = 0;
  }

  dispose() {
    this.renderer.dispose();
  }
}
