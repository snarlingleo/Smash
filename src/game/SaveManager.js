/* =====================================================
   SaveManager : persistance et méta-jeu
   - localStorage (principal) + IndexedDB (copie de secours)
   - Vies avec régénération par timer, pièces, boosters, skins, succès
   - Galerie des modèles complétés, missions quotidiennes
   - Export/import par code texte, partage de niveau par URL compressée (RLE + base64url)
   ===================================================== */
import { mulberry32, hashString, todayKey } from './LevelGenerator.js';

const LS_KEY = 'cubesmash.save.v1';
export const MAX_LIVES = 5;
export const LIFE_REGEN_MS = 15 * 60 * 1000;
export const PRICES = {
  life: 200,
  slot: 1500,
  boosters: { spring: 150, supercannon: 250, drone: 200, ufo: 300 }
};

/** Skins de canons/cubes : appliqués par main.js sur les matériaux. */
export const SKINS = [
  { id: 'classic', name: 'Classique', price: 0, metal: 0.25, rough: 0.4, glow: 0, cubeMetal: 0.04, cubeRough: 0.52 },
  { id: 'candy', name: 'Bonbon', price: 500, metal: 0.0, rough: 0.12, glow: 0.12, cubeMetal: 0.0, cubeRough: 0.3 },
  { id: 'gold', name: 'Métal doré', price: 800, metal: 0.95, rough: 0.22, glow: 0, cubeMetal: 0.35, cubeRough: 0.35 },
  { id: 'glow', name: 'Lumineux', price: 1200, metal: 0.1, rough: 0.35, glow: 0.45, cubeMetal: 0.0, cubeRough: 0.45 }
];

export const ACHIEVEMENTS = [
  { id: 'first', name: 'Premier pas', desc: 'Gagner 1 niveau', reward: 50, test: (d) => d.stats.wins >= 1 },
  { id: 'wins10', name: 'Habitué', desc: 'Gagner 10 niveaux', reward: 150, test: (d) => d.stats.wins >= 10 },
  { id: 'cubes500', name: 'Démolisseur', desc: 'Détruire 500 cubes', reward: 150, test: (d) => d.stats.cubes >= 500 },
  { id: 'cubes5000', name: 'Rouleau compresseur', desc: 'Détruire 5000 cubes', reward: 500, test: (d) => d.stats.cubes >= 5000 },
  { id: 'combo15', name: 'Enchaîneur', desc: 'Atteindre un combo x15', reward: 120, test: (d) => d.stats.maxCombo >= 15 },
  { id: 'merge10', name: 'Fusionneur', desc: 'Réaliser 10 fusions', reward: 150, test: (d) => d.stats.merges >= 10 },
  { id: 'bomb20', name: 'Artificier', desc: 'Faire exploser 20 bombes', reward: 150, test: (d) => d.stats.bombs >= 20 },
  { id: 'level10', name: 'Explorateur', desc: 'Atteindre le niveau 10', reward: 200, test: (d) => d.level >= 10 },
  { id: 'gallery5', name: 'Collectionneur', desc: '5 modèles en galerie', reward: 200, test: (d) => d.gallery.length >= 5 },
  { id: 'daily3', name: 'Assidu', desc: 'Terminer 3 Défis Quotidiens', reward: 250, test: (d) => d.stats.daily >= 3 }
];

const MISSION_TYPES = [
  { type: 'cubes', goals: [80, 150, 250], text: (n) => `Détruire ${n} cubes`, reward: 60 },
  { type: 'wins', goals: [1, 2, 3], text: (n) => `Gagner ${n} niveau${n > 1 ? 'x' : ''}`, reward: 80 },
  { type: 'merges', goals: [1, 2, 4], text: (n) => `Fusionner ${n} fois`, reward: 70 },
  { type: 'combo', goals: [8, 12, 16], text: (n) => `Combo x${n}`, reward: 80 },
  { type: 'bombs', goals: [1, 2, 3], text: (n) => `Exploser ${n} bombe${n > 1 ? 's' : ''}`, reward: 60 }
];

/* ---------- Encodage binaire / base64url ---------- */
function toB64Url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64Url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Compresse un niveau (RLE sur la grille) en chaîne base64url compatible URL. */
export function encodeLevel(level) {
  const [sx, sy, sz] = level.size;
  const N = sx * sy * sz;
  const cells = new Uint8Array(N);
  for (const v of level.voxels) {
    const [x, y, z, c, t = 1] = v;
    if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) continue;
    cells[x + sx * (y + sy * z)] = 1 + (((c % 8) + 8) % 8) + 8 * (t - 1);
  }
  const out = [sx, sy, sz];
  let i = 0;
  while (i < N) {
    const val = cells[i];
    let run = 1;
    while (i + run < N && cells[i + run] === val && run < 255) run++;
    out.push(run, val);
    i += run;
  }
  return toB64Url(Uint8Array.from(out));
}

/** Décompresse un niveau ; renvoie null si la chaîne est invalide. */
export function decodeLevel(code, name = 'Niveau partagé') {
  try {
    const b = fromB64Url(code);
    const [sx, sy, sz] = b;
    if (![sx, sy, sz].every((n) => n >= 1 && n <= 16)) return null;
    const N = sx * sy * sz;
    const voxels = [];
    let pos = 0;
    for (let i = 3; i + 1 < b.length; i += 2) {
      const run = b[i], val = b[i + 1];
      if (val) {
        const v = val - 1, c = v % 8, t = Math.floor(v / 8) + 1;
        if (t < 1 || t > 6) return null;
        for (let k = 0; k < run; k++) {
          const idx = pos + k;
          voxels.push([idx % sx, Math.floor(idx / sx) % sy, Math.floor(idx / (sx * sy)), c, t, t === 6 ? (c + 4) % 8 : -1]);
        }
      }
      pos += run;
    }
    if (pos !== N || !voxels.length) return null;
    return { name, size: [sx, sy, sz], voxels };
  } catch (e) { return null; }
}

/* ---------- IndexedDB (copie de secours) ---------- */
function idb() {
  return new Promise((resolve) => {
    try {
      const r = indexedDB.open('cubesmash', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
async function idbGet(key) {
  const db = await idb();
  if (!db) return null;
  return new Promise((res) => {
    try { const q = db.transaction('kv').objectStore('kv').get(key); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res(null); }
    catch (e) { res(null); }
  });
}
async function idbSet(key, val) {
  const db = await idb();
  if (!db) return;
  try { db.transaction('kv', 'readwrite').objectStore('kv').put(val, key); } catch (e) { /* ignoré */ }
}

/* ---------- Données par défaut ---------- */
function defaults() {
  return {
    v: 1, level: 1, coins: 100, lives: MAX_LIVES, nextLifeAt: 0,
    settings: { sound: true, vibe: true, colorblind: false, theme: null },
    boosters: { spring: 1, supercannon: 1, drone: 1, ufo: 1 },
    extraSlot: false,
    skins: { owned: ['classic'], active: 'classic' },
    gallery: [], achievements: {},
    stats: { cubes: 0, wins: 0, merges: 0, bombs: 0, maxCombo: 0, daily: 0 },
    missions: { date: '', list: [] },
    daily: { last: '' }, draft: ''
  };
}

function merge(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  for (const k of Object.keys(base)) {
    if (!(k in extra)) continue;
    const b = base[k], e = extra[k];
    if (b && typeof b === 'object' && !Array.isArray(b)) base[k] = merge(b, e);
    else if (Array.isArray(b) ? Array.isArray(e) : typeof e === typeof b || b === null) base[k] = e;
  }
  return base;
}

export class SaveManager {
  constructor() {
    this.data = defaults();
    this.listeners = [];
  }

  /** Charge la sauvegarde (localStorage, sinon IndexedDB). */
  async init() {
    let raw = null;
    try { raw = localStorage.getItem(LS_KEY); } catch (e) { /* stockage indisponible */ }
    if (!raw) raw = await idbGet(LS_KEY);
    if (raw) { try { this.data = merge(defaults(), JSON.parse(raw)); } catch (e) { /* données corrompues : valeurs par défaut */ } }
    this.tickLives();
    this.ensureMissions();
    this.commit();
    window.addEventListener('pagehide', () => this.commit(true));
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.commit(true); });
  }

  onChange(fn) { this.listeners.push(fn); }

  commit(silent = false) {
    const json = JSON.stringify(this.data);
    try { localStorage.setItem(LS_KEY, json); } catch (e) { /* quota ou mode privé */ }
    idbSet(LS_KEY, json);
    if (!silent) for (const fn of this.listeners) fn(this.data);
  }

  /* ---------- Réglages ---------- */
  get settings() { return this.data.settings; }
  setSetting(key, value) { this.data.settings[key] = value; this.commit(); }

  /* ---------- Pièces ---------- */
  addCoins(n) { this.data.coins += Math.max(0, Math.floor(n)); this.commit(); }
  spendCoins(n) {
    if (this.data.coins < n) return false;
    this.data.coins -= n; this.commit();
    return true;
  }

  /* ---------- Vies avec régénération ---------- */
  /** Applique la régénération écoulée ; renvoie true si le nombre de vies a changé. */
  tickLives(now = Date.now()) {
    const d = this.data;
    let changed = false;
    if (d.lives >= MAX_LIVES) { d.lives = MAX_LIVES; d.nextLifeAt = 0; return false; }
    if (!d.nextLifeAt) d.nextLifeAt = now + LIFE_REGEN_MS;
    while (d.lives < MAX_LIVES && now >= d.nextLifeAt) {
      d.lives++; d.nextLifeAt += LIFE_REGEN_MS; changed = true;
    }
    if (d.lives >= MAX_LIVES) d.nextLifeAt = 0;
    if (changed) this.commit();
    return changed;
  }
  /** Millisecondes avant la prochaine vie (0 si pleines). */
  timeToNextLife() { return this.data.lives >= MAX_LIVES ? 0 : Math.max(0, this.data.nextLifeAt - Date.now()); }
  useLife() {
    this.tickLives();
    if (this.data.lives <= 0) return false;
    if (this.data.lives >= MAX_LIVES) this.data.nextLifeAt = Date.now() + LIFE_REGEN_MS;
    this.data.lives--; this.commit();
    return true;
  }
  addLife(n = 1) {
    this.data.lives = Math.min(MAX_LIVES, this.data.lives + n);
    if (this.data.lives >= MAX_LIVES) this.data.nextLifeAt = 0;
    this.commit();
  }
  buyLife() {
    if (this.data.lives >= MAX_LIVES || !this.spendCoins(PRICES.life)) return false;
    this.addLife(1);
    return true;
  }

  /* ---------- Boosters, slot, skins ---------- */
  boosterCount(k) { return this.data.boosters[k] || 0; }
  useBooster(k) {
    if (this.boosterCount(k) <= 0) return false;
    this.data.boosters[k]--; this.commit();
    return true;
  }
  buyBooster(k) {
    if (!(k in PRICES.boosters) || !this.spendCoins(PRICES.boosters[k])) return false;
    this.data.boosters[k]++; this.commit();
    return true;
  }
  unlockExtraSlot() {
    if (this.data.extraSlot || !this.spendCoins(PRICES.slot)) return false;
    this.data.extraSlot = true; this.commit();
    return true;
  }
  ownsSkin(id) { return this.data.skins.owned.includes(id); }
  buySkin(id) {
    const s = SKINS.find((k) => k.id === id);
    if (!s || this.ownsSkin(id) || !this.spendCoins(s.price)) return false;
    this.data.skins.owned.push(id); this.commit();
    return true;
  }
  equipSkin(id) {
    if (!this.ownsSkin(id)) return false;
    this.data.skins.active = id; this.commit();
    return true;
  }

  /* ---------- Progression ---------- */
  completeLevel(index) {
    if (index >= this.data.level) this.data.level = index + 1;
    this.commit();
  }
  dailyDone(key = todayKey()) { return this.data.daily.last === key; }
  markDaily(key = todayKey()) {
    if (this.data.daily.last !== key) { this.data.daily.last = key; this.data.stats.daily++; this.commit(); }
  }
  setDraft(code) { this.data.draft = code; this.commit(true); }

  /* ---------- Galerie 3D ---------- */
  addGallery(level, name, stars) {
    const code = encodeLevel(level);
    const g = this.data.gallery;
    const found = g.find((e) => e.code === code);
    if (found) found.stars = Math.max(found.stars, stars);
    else g.unshift({ code, name, stars, date: todayKey() });
    if (g.length > 120) g.length = 120;
    this.commit();
  }

  /* ---------- Missions quotidiennes ---------- */
  ensureMissions() {
    const key = todayKey();
    if (this.data.missions.date === key && this.data.missions.list.length) return this.data.missions.list;
    const rng = mulberry32(hashString('missions-' + key));
    const pool = MISSION_TYPES.slice();
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    this.data.missions = {
      date: key,
      list: pool.slice(0, 3).map((m) => {
        const goal = m.goals[Math.floor(rng() * m.goals.length)];
        return { type: m.type, text: m.text(goal), goal, progress: 0, reward: m.reward, done: false };
      })
    };
    return this.data.missions.list;
  }

  /** Ajoute (mode 'add') ou fixe au maximum (mode 'max') la progression ; renvoie les missions terminées. */
  addMissionProgress(type, amount, mode = 'add') {
    const finished = [];
    for (const m of this.ensureMissions()) {
      if (m.type !== type || m.done) continue;
      m.progress = mode === 'max' ? Math.max(m.progress, amount) : m.progress + amount;
      if (m.progress >= m.goal) {
        m.progress = m.goal; m.done = true;
        this.data.coins += m.reward;
        finished.push(`${m.text} : +${m.reward} ●`);
      }
    }
    return finished;
  }

  /* ---------- Succès ---------- */
  checkAchievements() {
    const unlocked = [];
    for (const a of ACHIEVEMENTS) {
      if (this.data.achievements[a.id] || !a.test(this.data)) continue;
      this.data.achievements[a.id] = true;
      this.data.coins += a.reward;
      unlocked.push(`${a.name} : +${a.reward} ●`);
    }
    return unlocked;
  }

  /** Enregistre les statistiques d'une partie terminée ; renvoie les notifications à afficher. */
  recordRun({ cubes = 0, merges = 0, bombs = 0, combo = 0, win = false }) {
    const s = this.data.stats;
    s.cubes += cubes; s.merges += merges; s.bombs += bombs;
    s.maxCombo = Math.max(s.maxCombo, combo);
    if (win) s.wins++;
    const notes = [
      ...this.addMissionProgress('cubes', cubes),
      ...this.addMissionProgress('merges', merges),
      ...this.addMissionProgress('bombs', bombs),
      ...this.addMissionProgress('combo', combo, 'max'),
      ...(win ? this.addMissionProgress('wins', 1) : [])
    ];
    this.commit();
    const ach = this.checkAchievements();
    if (ach.length) this.commit();
    return [...notes, ...ach];
  }

  /* ---------- Export / import ---------- */
  exportCode() {
    return 'CSM1.' + toB64Url(new TextEncoder().encode(JSON.stringify(this.data)));
  }
  importCode(code) {
    try {
      const txt = String(code).trim();
      if (!txt.startsWith('CSM1.')) return false;
      const obj = JSON.parse(new TextDecoder().decode(fromB64Url(txt.slice(5))));
      if (!obj || typeof obj !== 'object' || typeof obj.level !== 'number') return false;
      this.data = merge(defaults(), obj);
      this.tickLives(); this.ensureMissions(); this.commit();
      return true;
    } catch (e) { return false; }
  }

  /* ---------- Partage de niveau par URL ---------- */
  shareUrl(level) {
    return `${location.origin}${location.pathname}#l=${encodeLevel(level)}`;
  }
  /** Niveau transporté par l'URL courante (#l=...), ou null. */
  static levelFromLocation() {
    const m = /[#&?]l=([A-Za-z0-9_-]+)/.exec(location.hash || '');
    return m ? decodeLevel(m[1]) : null;
  }
}
