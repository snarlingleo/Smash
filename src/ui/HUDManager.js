/* =====================================================
   HUDManager : liaison DOM ↔ jeu
   - Écrans, modales, toasts, confirmations
   - HUD de jeu : compteurs de munitions projetés, rampe, Fever, combo, boosters
   - Mode daltonien (symboles), boutique, galerie, éditeur de niveaux
   Toutes les interactions sortent via `events` (voir main.js).
   ===================================================== */
import { Emitter, VoxelGrid, PALETTE, COLOR_NAMES, COLOR_SYMBOLS, drawSymbol } from '../engine/VoxelGrid.js';
import { SKINS, PRICES, ACHIEVEMENTS, encodeLevel, decodeLevel } from '../game/SaveManager.js';

const $ = (id) => document.getElementById(id);
const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const SCREENS = { home: 'screen-home', game: 'screen-game', gallery: 'screen-gallery', shop: 'screen-shop', editor: 'screen-editor' };
const NAV_SCREENS = new Set(['home', 'gallery', 'shop']);
const BOOSTERS = {
  spring: { icon: '🌀', name: 'Ressort', desc: 'Mélange les canons des colonnes' },
  supercannon: { icon: '💥', name: 'Super-Canon', desc: 'Détruit une rangée entière' },
  drone: { icon: '🚁', name: 'Hélice', desc: 'Détruit les cubes bloquants' },
  ufo: { icon: '🛸', name: 'OVNI', desc: 'Aspire une zone sphérique' }
};
const TYPE_ID = { standard: 1, ice: 2, bomb: 3, lock: 4, key: 5, chameleon: 6 };
const GLYPH = { 2: '❄', 3: '●', 4: '🔒', 5: '🔑', 6: '◐' };
const ED = { sx: 12, sy: 6, sz: 12 };

export class HUDManager {
  /** @param {import('../game/SaveManager.js').SaveManager} save @param {import('../engine/AudioSynth.js').AudioSynth} audio */
  constructor(save, audio) {
    this.save = save;
    this.audio = audio;
    this.events = new Emitter();
    this.screen = 'loading';
    this.colorblind = false;
    this.shopTab = 'boosters';
    this._labels = new Map();
    this._slotKeys = [];
    this._cache = {};
    this._toastT = 0; this._comboT = 0;
    this._confirmResolve = null;
    this._off = { x: 0, y: 0 };

    this._bindNav();
    this._bindHome();
    this._bindModals();
    this._bindSettings();
    this._bindGame();
    this._bindShop();
    this._bindGallery();
    this._initEditor();

    // Son de clic sur tous les boutons
    $('app').addEventListener('click', (e) => { if (e.target.closest('button')) this.audio.click(); });
    window.addEventListener('resize', () => this._measure());
    this.syncSettings();
    this.refreshTopbar();
    this.refreshBoosters();
    this.save.onChange(() => {
      this.refreshTopbar(); this.refreshBoosters();
      if (this.screen === 'shop') this.renderShop();
    });
  }

  /* ---------- Écrans ---------- */
  showScreen(name) {
    this.screen = name;
    for (const id of Object.values(SCREENS)) $(id).hidden = true;
    $(SCREENS[name]).hidden = false;
    $('nav').hidden = !NAV_SCREENS.has(name);
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
    document.body.dataset.screen = name;
    $('loader').classList.add('done');
    this._measure();
  }

  _measure() {
    const r = $('cannon-labels').getBoundingClientRect();
    this._off.x = r.left; this._off.y = r.top;
  }

  /* ---------- Modales ---------- */
  openModal(id) {
    this.closeModals(true);
    $('modal-backdrop').hidden = false;
    $(id).hidden = false;
  }
  closeModals(keepBackdrop = false) {
    document.querySelectorAll('#app .modal').forEach((m) => { m.hidden = true; });
    if (!keepBackdrop) $('modal-backdrop').hidden = true;
    if (this._confirmResolve) { const r = this._confirmResolve; this._confirmResolve = null; r(false); }
  }

  toast(text, ms = 2200) {
    const t = $('toast');
    t.textContent = text; t.hidden = true; void t.offsetWidth; t.hidden = false;
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => { t.hidden = true; }, ms);
  }

  /** Confirmation modale : Promise<boolean>. */
  confirm(title, text, yes = 'Valider') {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('btn-confirm-yes').textContent = yes;
    this.openModal('modal-confirm');
    return new Promise((resolve) => { this._confirmResolve = resolve; });
  }

  _bindModals() {
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => this.closeModals()));
    const answer = (v) => {
      const r = this._confirmResolve; this._confirmResolve = null;
      $('modal-confirm').hidden = true; $('modal-backdrop').hidden = true;
      if (r) r(v);
    };
    $('btn-confirm-yes').addEventListener('click', () => answer(true));
    $('btn-confirm-no').addEventListener('click', () => answer(false));

    $('btn-next').addEventListener('click', () => { this.closeModals(); this.events.emit('next'); });
    $('btn-victory-home').addEventListener('click', () => { this.closeModals(); this.events.emit('home'); });
    $('btn-retry').addEventListener('click', () => { this.closeModals(); this.events.emit('retry'); });
    $('btn-defeat-home').addEventListener('click', () => { this.closeModals(); this.events.emit('home'); });
    $('btn-buy-life').addEventListener('click', () => this.events.emit('buy-life'));
    $('btn-daily-play').addEventListener('click', () => { this.closeModals(); this.events.emit('daily-play'); });

    // Sauvegarde et partage
    $('btn-export').addEventListener('click', () => this.showExport());
    $('btn-import').addEventListener('click', () => this.showImport());
    $('btn-save-copy').addEventListener('click', () => this._copy($('save-code').value));
    $('btn-save-apply').addEventListener('click', () => {
      const ok = this.save.importCode($('save-code').value);
      if (ok) { this.toast('Sauvegarde importée'); this.events.emit('imported'); } else this.toast('Code invalide');
    });
    $('btn-share-copy').addEventListener('click', () => this._copy($('share-url').value));
    $('btn-share-native').addEventListener('click', () => {
      if (navigator.share) navigator.share({ title: 'Cube Smash 3D', url: $('share-url').value }).catch(() => {});
    });
  }

  async _copy(text) {
    try { await navigator.clipboard.writeText(text); this.toast('Copié !'); }
    catch (e) {
      const ta = h('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); this.toast('Copié !'); } catch (_) { this.toast('Copie impossible'); }
      ta.remove();
    }
  }

  showExport() {
    $('save-title').textContent = 'Exporter la sauvegarde';
    $('save-help').textContent = 'Copiez ce code pour sauvegarder votre progression.';
    const ta = $('save-code'); ta.readOnly = true; ta.value = this.save.exportCode();
    $('btn-save-apply').hidden = true; $('btn-save-copy').hidden = false;
    this.openModal('modal-save');
  }
  showImport() {
    $('save-title').textContent = 'Importer une sauvegarde';
    $('save-help').textContent = 'Collez votre code. La progression actuelle sera remplacée.';
    const ta = $('save-code'); ta.readOnly = false; ta.value = '';
    $('btn-save-apply').hidden = false; $('btn-save-copy').hidden = true;
    this.openModal('modal-save');
  }
  showShare(url) {
    $('share-url').value = url;
    $('btn-share-native').hidden = !navigator.share;
    this.openModal('modal-share');
  }
  showDaily({ date, done }) {
    $('daily-date').textContent = date;
    $('daily-status').textContent = done ? 'Défi déjà relevé aujourd\'hui. Revenez demain !' : 'Une sculpture unique chaque jour, la même pour tous. Récompense : +150 ●';
    $('btn-daily-play').textContent = done ? 'Rejouer pour le plaisir' : 'Relever le défi';
    this.openModal('modal-daily');
  }
  showNoLives() { this.refreshTopbar(); this.openModal('modal-nolives'); }
  showDefeat() { this.openModal('modal-defeat'); }
  showVictory({ stars, coins, nextLabel }) {
    $('victory-coins').textContent = coins;
    $('btn-next').textContent = nextLabel;
    const spans = [...$('victory-stars').children];
    spans.forEach((s) => s.classList.remove('on'));
    this.openModal('modal-victory');
    spans.forEach((s, i) => { if (i < stars) setTimeout(() => { s.classList.add('on'); this.audio.coin(); }, 350 + i * 300); });
  }

  /* ---------- Barre supérieure ---------- */
  refreshTopbar() {
    this.save.tickLives();
    const d = this.save.data;
    const ms = this.save.timeToNextLife();
    const mm = String(Math.floor(ms / 60000)).padStart(2, '0'), ss = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    const timer = ms > 0 ? `${mm}:${ss}` : '';
    this._set('lives-count', d.lives);
    this._set('lives-timer', timer);
    this._set('coins-count', d.coins);
    this._set('shop-coins', d.coins);
    this._set('nolives-timer', timer || '--:--');
    this._set('life-price', PRICES.life);
  }
  _set(id, v) {
    const k = id; v = String(v);
    if (this._cache[k] === v) return;
    this._cache[k] = v;
    $(id).textContent = v;
  }
  /** À appeler une fois par seconde. */
  tick() { this.refreshTopbar(); }

  setPlayLevel(n) { $('play-level-num').textContent = n; }
  setDailyDot(on) { $('daily-dot').classList.toggle('off', !on); }

  refreshMissions() {
    const ul = $('missions-list');
    ul.textContent = '';
    for (const m of this.save.ensureMissions()) {
      const li = h('li', m.done ? 'done' : '');
      li.append(h('span', '', m.text), h('span', '', `${m.progress}/${m.goal}`));
      ul.appendChild(li);
    }
  }

  /* ---------- Navigation et accueil ---------- */
  _bindNav() {
    document.querySelectorAll('.nav-btn').forEach((b) => b.addEventListener('click', () => this.events.emit('nav', { to: b.dataset.nav })));
  }
  _bindHome() {
    $('btn-play').addEventListener('click', () => this.events.emit('play'));
    $('btn-daily').addEventListener('click', () => this.events.emit('daily'));
    $('btn-editor').addEventListener('click', () => this.events.emit('editor'));
    $('btn-settings').addEventListener('click', () => { this.syncSettings(); this.openModal('modal-settings'); });
  }

  /* ---------- Paramètres et mode daltonien ---------- */
  _bindSettings() {
    const bind = (id, key) => $(id).addEventListener('change', (e) => {
      this.save.setSetting(key, e.target.checked);
      if (key === 'colorblind') this.setColorblind(e.target.checked);
      this.events.emit('setting', { key, value: e.target.checked });
    });
    bind('sw-sound', 'sound'); bind('sw-vibe', 'vibe'); bind('sw-colorblind', 'colorblind');
    document.querySelectorAll('.theme-btn').forEach((b) => b.addEventListener('click', () => {
      this.save.setSetting('theme', b.dataset.theme);
      this.setThemeButton(b.dataset.theme);
      this.events.emit('setting', { key: 'theme', value: b.dataset.theme });
    }));
  }
  syncSettings() {
    const s = this.save.settings;
    $('sw-sound').checked = !!s.sound; $('sw-vibe').checked = !!s.vibe; $('sw-colorblind').checked = !!s.colorblind;
    this.setColorblind(!!s.colorblind);
    this.setThemeButton(s.theme || document.body.dataset.theme);
  }
  setThemeButton(name) {
    document.body.dataset.theme = name;
    document.querySelectorAll('.theme-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === name));
  }
  /** Mode daltonien : classe globale + symboles géométriques sur palette et compteurs. */
  setColorblind(v) {
    this.colorblind = !!v;
    document.body.classList.toggle('colorblind', this.colorblind);
    document.querySelectorAll('.swatch').forEach((s) => { s.dataset.symbol = COLOR_SYMBOLS[+s.dataset.color]; });
    if (this.ed) this.drawEditor();
  }

  /* ---------- HUD de jeu ---------- */
  _bindGame() {
    $('btn-quit').addEventListener('click', () => this.events.emit('quit'));
    $('btn-speed').addEventListener('click', () => {
      const on = $('btn-speed').getAttribute('aria-pressed') !== 'true';
      this.setSpeed(on);
      this.events.emit('speed', on);
    });
    document.querySelectorAll('.booster').forEach((b) => b.addEventListener('click', () => this.events.emit('booster', b.dataset.booster)));
    $('btn-assistant').addEventListener('click', () => this.events.emit('hint'));
    $('slot-6').addEventListener('click', () => this.events.emit('unlock-slot'));
  }

  setSpeed(on) { $('btn-speed').setAttribute('aria-pressed', on ? 'true' : 'false'); }
  setLevelLabel(text) { $('level-label').textContent = text; }
  setProgress(p) {
    const w = Math.round(p * 100) + '%';
    if (this._cache.prog !== w) { this._cache.prog = w; $('progress-fill').style.width = w; }
  }
  setFever(value, active) {
    const w = Math.round(value * 100) + '%';
    if (this._cache.fever !== w) { this._cache.fever = w; $('fever-fill').style.width = w; }
    if (this._cache.feverOn !== active) {
      this._cache.feverOn = active;
      $('fever').classList.toggle('active', active);
      $('fever-label').textContent = active ? 'FEVER x2' : 'FEVER';
    }
  }
  showCombo(n) {
    const c = $('combo');
    $('combo-num').textContent = n;
    c.hidden = true; void c.offsetWidth; c.hidden = false;
    clearTimeout(this._comboT);
    this._comboT = setTimeout(() => { c.hidden = true; }, 900);
  }
  resetGameHud() {
    this.setProgress(0); this.setFever(0, false); this.setSpeed(false);
    $('combo').hidden = true; this.updateLabels([]); this._slotKeys = [];
    document.querySelectorAll('#ramp .slot').forEach((s) => { s.classList.remove('filled', 'waiting'); s.style.borderColor = ''; });
  }

  /** Compteurs de munitions au-dessus des canons (positions écran fournies par CannonManager). */
  updateLabels(list) {
    const root = $('cannon-labels');
    const seen = new Set();
    for (const l of list) {
      seen.add(l.id);
      let el = this._labels.get(l.id);
      if (!el) { el = h('div', 'cannon-label'); root.appendChild(el); this._labels.set(l.id, el); }
      const txt = (this.colorblind ? COLOR_SYMBOLS[l.symbol] + ' ' : '') + l.text;
      if (el._t !== txt) { el._t = txt; el.textContent = txt; }
      const x = Math.round(l.x - this._off.x), y = Math.round(l.y - this._off.y);
      if (el._x !== x) { el._x = x; el.style.left = x + 'px'; }
      if (el._y !== y) { el._y = y; el.style.top = y + 'px'; }
      if (el._c !== l.color) { el._c = l.color; el.style.borderColor = l.color; }
      const glow = l.super ? `0 0 12px ${l.color}` : '';
      if (el._g !== glow) { el._g = glow; el.style.boxShadow = glow; }
    }
    for (const [id, el] of this._labels) if (!seen.has(id)) { el.remove(); this._labels.delete(id); }
  }

  /** Décore les slots de la rampe ; renvoie le nombre de slots occupés. */
  updateSlots(states) {
    const els = document.querySelectorAll('#ramp .slot');
    let filled = 0;
    states.forEach((st, i) => {
      const el = els[i];
      if (!el || el.classList.contains('slot-locked')) return;
      const key = st.filled ? `${st.color}|${st.waiting}|${st.super}` : '';
      if (st.filled) filled++;
      if (this._slotKeys[i] === key) return;
      this._slotKeys[i] = key;
      el.classList.toggle('filled', !!st.filled);
      el.classList.toggle('waiting', !!st.waiting);
      el.style.borderColor = st.filled ? st.color : '';
      el.style.boxShadow = st.super ? `0 0 14px ${st.color}` : '';
      const idx = st.filled ? PALETTE.indexOf(st.color) : -1;
      el.dataset.symbol = idx >= 0 ? COLOR_SYMBOLS[idx] : '';
    });
    return filled;
  }

  /** Active ou verrouille visuellement le 6e slot. */
  setExtraSlot(unlocked) {
    const el = $('slot-6');
    el.classList.toggle('slot-locked', !unlocked);
    el.textContent = '';
    if (!unlocked) {
      el.append(h('span', 'lock', '🔒'), h('span', 'slot-price', String(PRICES.slot)));
      el.setAttribute('aria-label', 'Débloquer un slot');
    } else el.setAttribute('aria-label', 'Slot 6');
    this._slotKeys = [];
  }

  refreshBoosters() {
    for (const k of Object.keys(BOOSTERS)) {
      const n = this.save.boosterCount(k);
      const c = document.querySelector(`[data-count="${k}"]`);
      if (c) c.textContent = n;
      const b = document.querySelector(`.booster[data-booster="${k}"]`);
      if (b) b.classList.toggle('disabled', n <= 0);
    }
  }

  /* ---------- Boutique ---------- */
  _bindShop() {
    document.querySelectorAll('#shop-tabs .tab').forEach((t) => t.addEventListener('click', () => {
      this.shopTab = t.dataset.tab;
      document.querySelectorAll('#shop-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
      this.renderShop();
    }));
  }

  renderShop() {
    const root = $('shop-items');
    root.textContent = '';
    const d = this.save.data;
    const item = (title, sub, btnText, onClick, disabled = false) => {
      const row = h('div', 'shop-item');
      const left = h('div');
      left.append(h('div', '', title), h('div', 'muted', sub));
      row.appendChild(left);
      if (btnText) {
        const b = h('button', 'btn-primary', btnText);
        b.style.padding = '8px 14px'; b.style.fontSize = '.9rem';
        b.disabled = disabled;
        b.addEventListener('click', onClick);
        row.appendChild(b);
      }
      root.appendChild(row);
    };
    if (this.shopTab === 'boosters') {
      for (const [k, o] of Object.entries(BOOSTERS)) {
        item(`${o.icon} ${o.name} (x${d.boosters[k]})`, o.desc, `${PRICES.boosters[k]} ●`, () => this.events.emit('buy', { kind: 'booster', id: k }), d.coins < PRICES.boosters[k]);
      }
      item('❤ Vie', `${d.lives}/5 vies`, `${PRICES.life} ●`, () => this.events.emit('buy-life'), d.coins < PRICES.life || d.lives >= 5);
    } else if (this.shopTab === 'skins') {
      for (const s of SKINS) {
        const owned = this.save.ownsSkin(s.id), active = d.skins.active === s.id;
        item(s.name, active ? 'Équipé' : owned ? 'Possédé' : 'Skin de canons et cubes',
          active ? '✓' : owned ? 'Équiper' : `${s.price} ●`,
          () => this.events.emit('buy', { kind: owned ? 'equip' : 'skin', id: s.id }),
          active || (!owned && d.coins < s.price));
      }
    } else {
      for (const a of ACHIEVEMENTS) {
        const ok = !!d.achievements[a.id];
        item(`${ok ? '🏆' : '🔒'} ${a.name}`, `${a.desc} · +${a.reward} ●`);
      }
    }
  }

  /* ---------- Galerie 3D ---------- */
  _bindGallery() {
    $('btn-gallery-back').addEventListener('click', () => this.events.emit('gallery-back'));
  }

  renderGallery() {
    const list = $('gallery-list');
    list.textContent = '';
    const g = this.save.data.gallery;
    $('gallery-count').textContent = `${g.length} modèle${g.length > 1 ? 's' : ''}`;
    $('gallery-hint').hidden = g.length > 0;
    for (const e of g) {
      const lvl = decodeLevel(e.code, e.name);
      if (!lvl) continue;
      const card = h('div', 'gallery-card');
      card.append(VoxelGrid.thumbnail(lvl, 200), h('div', '', e.name), h('div', 'muted', '★'.repeat(e.stars) + '☆'.repeat(3 - e.stars) + ' · ' + e.date));
      card.addEventListener('click', () => this.events.emit('gallery-select', { entry: e, level: lvl }));
      list.appendChild(card);
    }
    this.hideGalleryDetail();
  }
  showGalleryDetail(name) {
    $('gallery-list').hidden = true; $('gallery-hint').hidden = true;
    $('gallery-detail-name').textContent = name;
    $('gallery-detail').hidden = false;
  }
  hideGalleryDetail() {
    $('gallery-detail').hidden = true;
    $('gallery-list').hidden = false;
  }

  /* ---------- Éditeur de niveaux ---------- */
  _initEditor() {
    const cells = new Int16Array(ED.sx * ED.sy * ED.sz);
    this.ed = { layer: 0, color: 0, tool: 'standard', cells, painting: false, saveT: 0 };
    const cv = $('editor-grid');
    this._edCtx = cv.getContext('2d');

    const pal = $('editor-palette');
    PALETTE.forEach((hex, i) => {
      const s = h('button', 'swatch' + (i === 0 ? ' active' : ''));
      s.style.background = hex; s.dataset.color = i; s.setAttribute('aria-label', COLOR_NAMES[i]);
      s.addEventListener('click', () => {
        this.ed.color = i;
        pal.querySelectorAll('.swatch').forEach((x) => x.classList.toggle('active', x === s));
      });
      pal.appendChild(s);
    });
    document.querySelectorAll('#editor-types .tool').forEach((t) => t.addEventListener('click', () => {
      this.ed.tool = t.dataset.type;
      document.querySelectorAll('#editor-types .tool').forEach((x) => x.classList.toggle('active', x === t));
    }));
    $('editor-layer-max').textContent = ED.sy;
    $('editor-layer-range').max = ED.sy - 1;
    $('editor-layer-range').addEventListener('input', (e) => {
      this.ed.layer = +e.target.value;
      $('editor-layer-num').textContent = this.ed.layer + 1;
      this.drawEditor();
    });

    const at = (e) => {
      const r = cv.getBoundingClientRect();
      return [Math.floor(((e.clientX - r.left) / r.width) * ED.sx), Math.floor(((e.clientY - r.top) / r.height) * ED.sz)];
    };
    cv.addEventListener('pointerdown', (e) => { this.ed.painting = true; cv.setPointerCapture(e.pointerId); this._paint(...at(e)); });
    cv.addEventListener('pointermove', (e) => { if (this.ed.painting) this._paint(...at(e)); });
    const stop = () => { this.ed.painting = false; };
    cv.addEventListener('pointerup', stop); cv.addEventListener('pointercancel', stop);

    $('btn-editor-back').addEventListener('click', () => this.events.emit('editor-back'));
    $('btn-editor-clear').addEventListener('click', async () => {
      if (await this.confirm('Tout effacer ?', 'La sculpture en cours sera supprimée.', 'Effacer')) {
        this.ed.cells.fill(0); this.drawEditor(); this._saveDraft();
      }
    });
    $('btn-editor-play').addEventListener('click', () => this._editorAction('editor-play'));
    $('btn-editor-share').addEventListener('click', () => this._editorAction('editor-share'));
  }

  _editorAction(evt) {
    const level = this.getEditorLevel();
    if (!level.voxels.length) { this.toast('Dessinez au moins un cube'); return; }
    this.events.emit(evt, { level });
  }

  _paint(x, z) {
    const E = this.ed;
    if (x < 0 || z < 0 || x >= ED.sx || z >= ED.sz) return;
    const idx = x + ED.sx * (E.layer + ED.sy * z);
    const val = E.tool === 'erase' ? 0 : 1 + E.color + 8 * (TYPE_ID[E.tool] - 1);
    if (E.cells[idx] === val) return;
    E.cells[idx] = val;
    this.drawEditor();
    this._saveDraft();
  }

  _saveDraft() {
    clearTimeout(this.ed.saveT);
    this.ed.saveT = setTimeout(() => {
      const lvl = this.getEditorLevel();
      this.save.setDraft(lvl.voxels.length ? encodeLevel(lvl) : '');
    }, 400);
  }

  /** Niveau courant de l'éditeur (format moteur : y = hauteur, couches = y). */
  getEditorLevel() {
    const voxels = [];
    const c = this.ed.cells;
    for (let z = 0; z < ED.sz; z++) for (let y = 0; y < ED.sy; y++) for (let x = 0; x < ED.sx; x++) {
      const v = c[x + ED.sx * (y + ED.sy * z)];
      if (!v) continue;
      const k = v - 1, col = k % 8, t = Math.floor(k / 8) + 1;
      voxels.push([x, y, z, col, t, t === 6 ? (col + 4) % 8 : -1]);
    }
    return { name: 'Ma création', size: [ED.sx, ED.sy, ED.sz], voxels };
  }

  /** Charge le brouillon sauvegardé et affiche la grille. */
  enterEditor() {
    const draft = this.save.data.draft;
    if (draft && !this.ed.cells.some((v) => v)) {
      const lvl = decodeLevel(draft, 'Ma création');
      if (lvl && lvl.size[0] === ED.sx && lvl.size[1] === ED.sy && lvl.size[2] === ED.sz) {
        for (const [x, y, z, c, t] of lvl.voxels) this.ed.cells[x + ED.sx * (y + ED.sy * z)] = 1 + c + 8 * (t - 1);
      }
    }
    this.drawEditor();
  }

  drawEditor() {
    const cv = $('editor-grid'), ctx = this._edCtx, E = this.ed;
    const cs = cv.width / ED.sx;
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (let z = 0; z < ED.sz; z++) for (let x = 0; x < ED.sx; x++) {
      ctx.fillStyle = (x + z) % 2 ? 'rgba(255,255,255,.05)' : 'rgba(255,255,255,.09)';
      ctx.fillRect(x * cs, z * cs, cs, cs);
      // Couche inférieure en transparence (repère de hauteur)
      if (E.layer > 0) {
        const below = E.cells[x + ED.sx * (E.layer - 1 + ED.sy * z)];
        if (below) { ctx.globalAlpha = 0.28; ctx.fillStyle = PALETTE[(below - 1) % 8]; ctx.fillRect(x * cs + 3, z * cs + 3, cs - 6, cs - 6); ctx.globalAlpha = 1; }
      }
      const v = E.cells[x + ED.sx * (E.layer + ED.sy * z)];
      if (!v) continue;
      const k = v - 1, col = k % 8, t = Math.floor(k / 8) + 1;
      ctx.fillStyle = PALETTE[col];
      ctx.fillRect(x * cs + 2, z * cs + 2, cs - 4, cs - 4);
      ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 2; ctx.strokeRect(x * cs + 2, z * cs + 2, cs - 4, cs - 4);
      if (this.colorblind && t === 1) drawSymbol(ctx, col, x * cs + cs / 2, z * cs + cs / 2, cs * 0.26, 'rgba(15,15,25,.85)', '#fff');
      else if (GLYPH[t]) { ctx.font = `${cs * 0.55}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#fff'; ctx.fillText(GLYPH[t], x * cs + cs / 2, z * cs + cs / 2 + 2); }
    }
    ctx.strokeStyle = 'rgba(255,255,255,.2)'; ctx.lineWidth = 1;
    for (let i = 0; i <= ED.sx; i++) {
      ctx.beginPath(); ctx.moveTo(i * cs, 0); ctx.lineTo(i * cs, cv.height); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * cs); ctx.lineTo(cv.width, i * cs); ctx.stroke();
    }
  }
}
