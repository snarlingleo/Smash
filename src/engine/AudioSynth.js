/* =====================================================
   AudioSynth : synthétiseur d'effets sonores 100 % procédural (Web Audio API)
   - Aucun fichier audio : oscillateurs + bruit filtré
   - Gamme pentatonique ascendante pilotée par le combo
   - Limitation du nombre de voix et anti-spam par type de son
   ===================================================== */

// Gamme pentatonique majeure (demi-tons) : toujours harmonieuse quel que soit l'enchaînement
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31];
const BASE_FREQ = 523.25; // Do5

/** Fréquence de la n-ième note de la gamme ascendante. */
const note = (i) => BASE_FREQ * Math.pow(2, SCALE[Math.max(0, Math.min(i, SCALE.length - 1))] / 12);

export class AudioSynth {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.enabled = true;
    this.volume = 0.55;
    this.active = 0;          // nombre de voix actives
    this.maxVoices = 28;
    this._last = Object.create(null);
  }

  /** À appeler lors d'un geste utilisateur (politique d'autoplay des navigateurs). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 6;
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? this.volume : 0;
      this.master.connect(comp).connect(this.ctx.destination);
      // Tampon de bruit blanc partagé (2 s)
      const len = this.ctx.sampleRate * 2;
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
  }

  setEnabled(v) {
    this.enabled = !!v;
    if (this.master) this.master.gain.value = this.enabled ? this.volume : 0;
  }

  /** Anti-spam : refuse un son déclenché trop vite après le précédent du même type. */
  _gate(name, gapMs) {
    const now = performance.now();
    if (now - (this._last[name] || 0) < gapMs) return false;
    this._last[name] = now;
    return true;
  }

  _ready() {
    return this.enabled && this.ctx && this.ctx.state === 'running' && this.active < this.maxVoices;
  }

  /** Oscillateur à enveloppe exponentielle avec glissando optionnel. */
  _osc({ type = 'sine', f0, f1 = f0, dur = 0.15, vol = 0.25, delay = 0, attack = 0.004 }) {
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.03);
    this.active++;
    o.onended = () => { this.active--; g.disconnect(); };
  }

  /** Bruit filtré (souffles, explosions, craquements). */
  _noise({ dur = 0.2, vol = 0.25, delay = 0, type = 'lowpass', f0 = 2000, f1 = f0, q = 1 }) {
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) filter.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5, dur + 0.05);
    this.active++;
    src.onended = () => { this.active--; g.disconnect(); filter.disconnect(); };
  }

  // ---------- Effets de jeu ----------

  /** Tir d'un canon. */
  shoot() {
    if (!this._ready() || !this._gate('shoot', 40)) return;
    this._osc({ type: 'square', f0: 620, f1: 190, dur: 0.08, vol: 0.05 });
    this._noise({ dur: 0.05, vol: 0.05, type: 'highpass', f0: 3000 });
  }

  /** Impact simple sur un cube sans destruction. */
  impact() {
    if (!this._ready() || !this._gate('impact', 30)) return;
    this._osc({ type: 'triangle', f0: 240, f1: 90, dur: 0.07, vol: 0.14 });
  }

  /** Destruction d'un cube : la hauteur de la note monte avec le combo. */
  destroy(combo = 1) {
    if (!this._ready() || !this._gate('destroy', 18)) return;
    const f = note(combo - 1);
    this._osc({ type: 'triangle', f0: f, dur: 0.22, vol: 0.2 });
    this._osc({ type: 'sine', f0: f * 2, dur: 0.12, vol: 0.07, delay: 0.01 });
    this._noise({ dur: 0.04, vol: 0.07, type: 'highpass', f0: 4200 });
  }

  /** Fissure d'un bloc de glace. */
  crack() {
    if (!this._ready() || !this._gate('crack', 40)) return;
    this._noise({ dur: 0.12, vol: 0.2, type: 'highpass', f0: 3500, f1: 6500, q: 4 });
    this._osc({ type: 'sine', f0: 2400, f1: 1800, dur: 0.1, vol: 0.08 });
    this._osc({ type: 'sine', f0: 3100, f1: 2500, dur: 0.08, vol: 0.06, delay: 0.04 });
  }

  /** Changement de couleur du caméléon. */
  chameleon() {
    if (!this._ready() || !this._gate('cham', 50)) return;
    this._osc({ type: 'sine', f0: 600, dur: 0.07, vol: 0.14 });
    this._osc({ type: 'sine', f0: 900, dur: 0.1, vol: 0.14, delay: 0.07 });
  }

  /** Bloc cadenas touché sans effet. */
  blocked() {
    if (!this._ready() || !this._gate('blocked', 80)) return;
    this._osc({ type: 'square', f0: 160, f1: 120, dur: 0.1, vol: 0.09 });
  }

  /** Déverrouillage des cadenas. */
  unlock_() {
    if (!this._ready()) return;
    [0, 4, 7].forEach((s, i) => this._osc({ type: 'triangle', f0: BASE_FREQ * Math.pow(2, s / 12), dur: 0.18, vol: 0.18, delay: i * 0.07 }));
  }

  /** Explosion d'une bombe. */
  bomb() {
    if (!this._ready()) return;
    this._noise({ dur: 0.75, vol: 0.55, type: 'lowpass', f0: 2200, f1: 90, q: 0.8 });
    this._osc({ type: 'sine', f0: 150, f1: 32, dur: 0.6, vol: 0.5 });
    this._noise({ dur: 0.2, vol: 0.25, type: 'highpass', f0: 1500 });
  }

  /** Fusion de trois canons. */
  merge() {
    if (!this._ready()) return;
    [0, 4, 7, 12].forEach((s, i) => this._osc({ type: 'triangle', f0: BASE_FREQ * Math.pow(2, s / 12), dur: 0.2, vol: 0.2, delay: i * 0.06 }));
    this._osc({ type: 'sine', f0: 2093, f1: 3136, dur: 0.4, vol: 0.06, delay: 0.2 });
  }

  /** Canon posé sur la rampe. */
  place() {
    if (!this._ready() || !this._gate('place', 40)) return;
    this._osc({ type: 'sine', f0: 380, f1: 720, dur: 0.09, vol: 0.18 });
  }

  /** Action refusée (rampe pleine, etc.). */
  error() {
    if (!this._ready() || !this._gate('error', 150)) return;
    this._osc({ type: 'sawtooth', f0: 150, f1: 90, dur: 0.18, vol: 0.12 });
  }

  /** Activation du mode Fever. */
  fever() {
    if (!this._ready()) return;
    this._osc({ type: 'sawtooth', f0: 220, f1: 880, dur: 0.45, vol: 0.12 });
    this._osc({ type: 'sine', f0: 440, f1: 1760, dur: 0.45, vol: 0.1 });
  }

  /** Sons des 4 boosters : spring | supercannon | drone | ufo. */
  booster(kind) {
    if (!this._ready()) return;
    switch (kind) {
      case 'spring':
        this._osc({ type: 'sine', f0: 180, f1: 700, dur: 0.18, vol: 0.25 });
        this._osc({ type: 'sine', f0: 700, f1: 240, dur: 0.22, vol: 0.2, delay: 0.18 });
        break;
      case 'supercannon':
        this._osc({ type: 'sawtooth', f0: 1100, f1: 90, dur: 0.5, vol: 0.2 });
        this._noise({ dur: 0.5, vol: 0.25, type: 'bandpass', f0: 3000, f1: 300, q: 2 });
        break;
      case 'drone':
        for (let i = 0; i < 8; i++) this._osc({ type: 'sawtooth', f0: 95 + (i % 2) * 8, dur: 0.14, vol: 0.09, delay: i * 0.12 });
        break;
      case 'ufo':
        this._osc({ type: 'sine', f0: 300, f1: 900, dur: 0.6, vol: 0.18 });
        this._osc({ type: 'sine', f0: 320, f1: 940, dur: 0.6, vol: 0.14, delay: 0.02 });
        this._osc({ type: 'triangle', f0: 900, f1: 200, dur: 0.5, vol: 0.14, delay: 0.6 });
        break;
      default: break;
    }
  }

  /** Clic d'interface. */
  click() {
    if (!this._ready() || !this._gate('click', 40)) return;
    this._osc({ type: 'triangle', f0: 700, f1: 520, dur: 0.05, vol: 0.14 });
  }

  /** Gain de pièces. */
  coin() {
    if (!this._ready() || !this._gate('coin', 50)) return;
    this._osc({ type: 'square', f0: 988, dur: 0.07, vol: 0.08 });
    this._osc({ type: 'square', f0: 1319, dur: 0.18, vol: 0.08, delay: 0.07 });
  }

  /** Fanfare de victoire. */
  victory() {
    if (!this._ready()) return;
    [0, 4, 7, 12, 16, 19, 24].forEach((s, i) =>
      this._osc({ type: 'triangle', f0: BASE_FREQ * Math.pow(2, s / 12), dur: 0.28, vol: 0.22, delay: i * 0.1 }));
    [0, 4, 7, 12].forEach((s) =>
      this._osc({ type: 'sine', f0: BASE_FREQ * Math.pow(2, s / 12), dur: 0.9, vol: 0.12, delay: 0.75 }));
  }

  /** Jingle de défaite. */
  defeat() {
    if (!this._ready()) return;
    [7, 4, 0, -5].forEach((s, i) =>
      this._osc({ type: 'sawtooth', f0: BASE_FREQ * Math.pow(2, s / 12) * 0.5, dur: 0.3, vol: 0.14, delay: i * 0.16 }));
  }
}
