/* =====================================================
   main.js : point d'entrée, machine à états et boucle de jeu
   États : ACCUEIL, JEU, VICTOIRE, DEFAITE, GALERIE, EDITEUR, BOUTIQUE
   Mode 2x : dt multiplié par 2 pour la simulation, rendu en temps réel.
   ===================================================== */
import { SceneManager } from './engine/SceneManager.js';
import { VoxelGrid } from './engine/VoxelGrid.js';
import { CannonManager } from './engine/CannonManager.js';
import { AudioSynth } from './engine/AudioSynth.js';
import { getCampaignLevel, getDailyLevel, prepareCustom } from './game/LevelGenerator.js';
import { todayKey } from './game/LevelGenerator.js';
import { SaveManager, SKINS, PRICES } from './game/SaveManager.js';
import { HUDManager } from './ui/HUDManager.js';

const State = Object.freeze({
  ACCUEIL: 'ACCUEIL', JEU: 'JEU', VICTOIRE: 'VICTOIRE', DEFAITE: 'DEFAITE',
  GALERIE: 'GALERIE', EDITEUR: 'EDITEUR', BOUTIQUE: 'BOUTIQUE'
});

/** Icône Apple (PNG 180x180) générée par canvas. */
function makeAppleIcon() {
  try {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 180;
    const c = cv.getContext('2d');
    c.fillStyle = '#2b2d5b'; c.fillRect(0, 0, 180, 180);
    const cx = 90, cy = 92, s = 46;
    c.fillStyle = '#ffd166'; c.beginPath(); c.moveTo(cx, cy - s * 1.2); c.lineTo(cx + s * 1.1, cy - s * 0.6); c.lineTo(cx, cy); c.lineTo(cx - s * 1.1, cy - s * 0.6); c.fill();
    c.fillStyle = '#ef476f'; c.beginPath(); c.moveTo(cx - s * 1.1, cy - s * 0.6); c.lineTo(cx, cy); c.lineTo(cx, cy + s * 1.2); c.lineTo(cx - s * 1.1, cy + s * 0.6); c.fill();
    c.fillStyle = '#ff7a45'; c.beginPath(); c.moveTo(cx + s * 1.1, cy - s * 0.6); c.lineTo(cx, cy); c.lineTo(cx, cy + s * 1.2); c.lineTo(cx + s * 1.1, cy + s * 0.6); c.fill();
    document.getElementById('apple-icon').href = cv.toDataURL('image/png');
  } catch (e) { /* icône SVG de repli conservée */ }
}

async function boot() {
  const loaderText = document.getElementById('loader-text');
  makeAppleIcon();

  const save = new SaveManager();
  await save.init();

  const audio = new AudioSynth();
  audio.setEnabled(save.settings.sound);
  document.addEventListener('pointerdown', () => audio.unlock(), { capture: true });

  let sm;
  try { sm = new SceneManager(document.getElementById('game-canvas')); }
  catch (e) { loaderText.textContent = 'WebGL indisponible sur cet appareil.'; return; }

  const grid = new VoxelGrid(sm.sculpture);
  const cannons = new CannonManager({ sceneManager: sm, voxelGrid: grid, audio });
  const hud = new HUDManager(save, audio);

  let state = State.ACCUEIL;
  let session = null;           // partie en cours
  let speed2x = false;
  let lastEntry = null;         // pour « Rejouer »

  const vibrate = (p) => { if (save.settings.vibe && navigator.vibrate) navigator.vibrate(p); };
  const setState = (s) => { state = s; document.body.dataset.state = s; };

  /* ---------- Thèmes et skins ---------- */
  function applyTheme(name) {
    document.body.dataset.theme = name;
    sm.setTheme(name);
    hud.setThemeButton(name);
  }
  function applySkin(id) {
    const s = SKINS.find((k) => k.id === id) || SKINS[0];
    for (const m of cannons.mats.color) {
      m.metalness = s.metal; m.roughness = s.rough;
      m.emissive.copy(m.color).multiplyScalar(s.glow);
    }
    grid.material.metalness = s.cubeMetal; grid.material.roughness = s.cubeRough;
  }
  function applyAccessibility() {
    grid.setColorblind(save.settings.colorblind);
    cannons.setColorblind(save.settings.colorblind);
  }

  /* ---------- Affichage d'un modèle 3D (accueil, galerie) ---------- */
  function showModel(level, view) {
    grid.load(level);
    sm.setPedestal(Math.max(grid.sx, grid.sz) / 2 + 0.6, grid.bottomY);
    sm.setSculptureRadius(grid.radius);
    sm.setView(view);
  }

  function stopGame() {
    cannons.setActive(false);
    cannons.setColumns([]);
    hud.resetGameHud();
    speed2x = false;
    session = null;
  }

  /* ---------- Écrans ---------- */
  function goHome() {
    hud.closeModals();
    stopGame();
    showModel(getCampaignLevel(save.data.level).level, 'home');
    hud.setPlayLevel(save.data.level);
    hud.refreshMissions();
    hud.setDailyDot(!save.dailyDone());
    hud.showScreen('home');
    setState(State.ACCUEIL);
  }

  function goGallery() {
    stopGame();
    grid.clear();
    sm.setPedestal(5, -4);
    sm.setView('gallery');
    hud.renderGallery();
    hud.showScreen('gallery');
    setState(State.GALERIE);
  }

  function goShop() {
    stopGame();
    showModel(getCampaignLevel(save.data.level).level, 'gallery');
    hud.renderShop();
    hud.showScreen('shop');
    setState(State.BOUTIQUE);
  }

  function goEditor() {
    stopGame();
    grid.clear();
    sm.setView('editor');
    hud.showScreen('editor');
    hud.enterEditor();
    setState(State.EDITEUR);
  }

  /* ---------- Démarrage d'une partie ---------- */
  /** entry : { level, columns, kind:'campaign'|'daily'|'shared'|'editor', index?, title } */
  function startGame(entry) {
    hud.closeModals();
    lastEntry = entry;
    session = { entry, cubes: 0, merges: 0, bombs: 0, combo: 0, maxSlots: 0, startAmmo: 0 };
    speed2x = false;

    grid.load(entry.level);
    sm.setPedestal(Math.max(grid.sx, grid.sz) / 2 + 0.6, grid.bottomY);
    sm.setSculptureRadius(grid.radius);
    sm.setView('game');
    sm.snapRotation(0.5, 0.5);

    hud.showScreen('game');                   // l'écran doit être visible avant relayout()
    hud.setLevelLabel(entry.title);
    hud.resetGameHud();
    hud.setExtraSlot(save.data.extraSlot);
    hud.refreshBoosters();

    cannons.setColumns(entry.columns);
    cannons.setExtraSlot(save.data.extraSlot);
    cannons.setActive(true);
    cannons.relayout(true);
    applyAccessibility();
    session.startAmmo = cannons.totalAmmo();
    setState(State.JEU);
  }

  function startCampaign(index = save.data.level) {
    save.tickLives();
    if (save.data.lives <= 0) { hud.showNoLives(); return; }
    const { level, columns } = getCampaignLevel(index);
    startGame({ level, columns, kind: 'campaign', index, title: `Niveau ${index}` });
  }

  function startDaily() {
    save.tickLives();
    if (save.data.lives <= 0) { hud.showNoLives(); return; }
    const { level, columns } = getDailyLevel(todayKey());
    startGame({ level, columns, kind: 'daily', title: 'Défi Quotidien' });
  }

  /* ---------- Fin de partie ---------- */
  function victory() {
    if (state !== State.JEU || !session) return;
    setState(State.VICTOIRE);
    cannons.setActive(false);
    const { entry } = session;
    // Étoiles : moins la rampe a été saturée, meilleure est la note
    const stars = session.maxSlots <= 3 ? 3 : session.maxSlots <= 4 ? 2 : 1;
    const coins = 40 + stars * 20 + (entry.kind === 'daily' ? 150 : 0);
    save.addCoins(coins);
    if (entry.kind === 'campaign') save.completeLevel(entry.index);
    if (entry.kind === 'daily') save.markDaily();
    if (entry.kind === 'campaign' || entry.kind === 'daily') save.addGallery(entry.level, entry.kind === 'daily' ? entry.level.name : `Niveau ${entry.index} · ${entry.level.name}`, stars);
    const notes = save.recordRun({ cubes: session.cubes, merges: session.merges, bombs: session.bombs, combo: session.combo, win: true });
    audio.victory(); sm.shake(0.6, 0.5); vibrate([60, 40, 60, 40, 120]);
    setTimeout(() => {
      if (state !== State.VICTOIRE) return;
      hud.showVictory({ stars, coins, nextLabel: entry.kind === 'campaign' ? 'Niveau suivant' : 'Accueil' });
      notes.forEach((n, i) => setTimeout(() => hud.toast('🏅 ' + n, 2600), 900 + i * 1400));
    }, 700);
  }

  function defeat() {
    if (state !== State.JEU || !session) return;
    setState(State.DEFAITE);
    const { entry } = session;
    if (entry.kind === 'campaign' || entry.kind === 'daily') save.useLife();
    save.recordRun({ cubes: session.cubes, merges: session.merges, bombs: session.bombs, combo: session.combo, win: false });
    vibrate([100, 60, 100]);
    hud.showDefeat();
  }

  /* ---------- Événements du moteur ---------- */
  grid.events.on('cleared', victory);
  grid.events.on('bomb', () => { if (session) session.bombs++; });
  cannons.events.on('defeat', defeat);
  cannons.events.on('destroy', () => { if (session) session.cubes++; });
  cannons.events.on('merge', () => { if (session) session.merges++; });
  cannons.events.on('combo', ({ n }) => { if (session) session.combo = Math.max(session.combo, n); hud.showCombo(n); });
  cannons.events.on('fever', ({ active }) => { if (active) { hud.toast('🔥 FEVER ! Cadence x2', 1500); vibrate([30, 20, 30]); } });
  cannons.events.on('haptic', vibrate);
  cannons.events.on('noslot', () => hud.toast('Rampe pleine !', 1200));

  sm.events.on('tap', ({ x, y }) => { if (state === State.JEU) cannons.tap(x, y); });

  /* ---------- Boosters ---------- */
  function useBooster(kind) {
    if (state !== State.JEU) return;
    if (save.boosterCount(kind) <= 0) { hud.toast('Booster épuisé : rendez-vous en Boutique'); audio.error(); return; }
    let ok = false;
    switch (kind) {
      case 'spring': ok = cannons.shuffleColumns(); break;
      case 'supercannon': ok = !!grid.superCannon(); if (ok) sm.shake(0.9, 0.5); break;
      case 'drone': ok = !!grid.droneStrike(); break;
      case 'ufo': ok = !!grid.ufoStrike(); if (ok) sm.shake(0.4, 0.8); break;
      default: break;
    }
    if (!ok) { hud.toast('Aucun effet possible pour l\'instant'); return; }
    save.useBooster(kind);
    audio.booster(kind);
    vibrate(30);
  }

  /* ---------- Liaisons HUD → jeu ---------- */
  const on = (name, fn) => hud.events.on(name, fn);

  on('play', () => startCampaign());
  on('next', () => { if (session && session.entry.kind === 'campaign') startCampaign(save.data.level); else goHome(); });
  on('home', goHome);
  on('retry', () => {
    save.tickLives();
    if (save.data.lives <= 0) { hud.showNoLives(); return; }
    if (lastEntry) startGame(lastEntry);
  });
  on('nav', ({ to }) => { if (to === 'home') goHome(); else if (to === 'gallery') goGallery(); else if (to === 'shop') goShop(); });

  on('quit', async () => {
    if (state !== State.JEU || !session) return;
    const costs = session.entry.kind === 'campaign' || session.entry.kind === 'daily';
    const ok = await hud.confirm('Quitter la partie ?', costs ? 'Quitter coûtera 1 vie.' : 'La partie en cours sera perdue.', 'Quitter');
    if (!ok || state !== State.JEU) return;
    if (costs) save.useLife();
    goHome();
  });

  on('speed', (v) => { speed2x = v; });
  on('booster', useBooster);
  on('hint', () => {
    if (state !== State.JEU) return;
    const col = cannons.hint();
    hud.toast(col >= 0 ? 'Jouez le canon surligné' : 'Aucun canon utile pour le moment', 1600);
  });

  on('unlock-slot', async () => {
    if (state !== State.JEU || save.data.extraSlot) return;
    if (save.data.coins < PRICES.slot) { hud.toast(`Il faut ${PRICES.slot} ● pour débloquer ce slot`); return; }
    if (await hud.confirm('Débloquer le slot ?', `Coût : ${PRICES.slot} ●`, 'Débloquer') && save.unlockExtraSlot()) {
      hud.setExtraSlot(true);
      cannons.unlockExtraSlot();
      audio.merge();
    }
  });

  on('daily', () => hud.showDaily({ date: todayKey(), done: save.dailyDone() }));
  on('daily-play', startDaily);

  on('buy-life', () => {
    if (save.buyLife()) { hud.toast('+1 ❤'); audio.coin(); hud.closeModals(); }
    else hud.toast(save.data.lives >= 5 ? 'Vies déjà au maximum' : 'Pièces insuffisantes');
  });
  on('buy', ({ kind, id }) => {
    let ok = false;
    if (kind === 'booster') ok = save.buyBooster(id);
    else if (kind === 'skin') ok = save.buySkin(id) && save.equipSkin(id);
    else if (kind === 'equip') ok = save.equipSkin(id);
    if (kind !== 'equip') ok ? audio.coin() : hud.toast('Pièces insuffisantes');
    if (ok && kind !== 'booster') applySkin(save.data.skins.active);
    hud.renderShop();
  });

  on('setting', ({ key, value }) => {
    if (key === 'sound') audio.setEnabled(value);
    else if (key === 'colorblind') applyAccessibility();
    else if (key === 'theme') applyTheme(value);
  });
  on('imported', () => location.reload());

  on('gallery-select', ({ entry, level }) => {
    showModel(level, 'gallery');
    hud.showGalleryDetail(entry.name);
  });
  on('gallery-back', () => { grid.clear(); hud.hideGalleryDetail(); });

  on('editor', goEditor);
  on('editor-back', goHome);
  on('editor-share', ({ level }) => hud.showShare(save.shareUrl(level)));
  on('editor-play', ({ level }) => {
    const { columns } = prepareCustom(level);
    startGame({ level, columns, kind: 'editor', title: 'Création' });
  });

  /* ---------- Initialisation visuelle ---------- */
  applyTheme(save.settings.theme || SceneManager.seasonalTheme() || 'studio');
  applySkin(save.data.skins.active);
  applyAccessibility();

  /* ---------- Boucle principale ---------- */
  let last = performance.now();
  let secAcc = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const real = Math.min(0.1, (now - last) / 1000);
    last = now;
    const dt = state === State.JEU && speed2x ? real * 2 : real;

    sm.update(dt);
    grid.update(dt);
    cannons.update(dt, now / 1000);

    if (state === State.JEU && session) {
      hud.setProgress(grid.progress());
      hud.updateLabels(cannons.getLabels());
      const filled = hud.updateSlots(cannons.getSlotStates());
      if (filled > session.maxSlots) session.maxSlots = filled;
      const st = cannons.getState();
      hud.setFever(st.fever, st.feverActive);
    }

    secAcc += real;
    if (secAcc >= 1) { secAcc = 0; hud.tick(); }
    sm.render(real);
  }

  /* ---------- Démarrage ---------- */
  const shared = SaveManager.levelFromLocation();
  if (shared) {
    history.replaceState(null, '', location.pathname + location.search);   // nettoie le hash
    const { columns } = prepareCustom(shared);
    startGame({ level: shared, columns, kind: 'shared', title: 'Niveau partagé' });
  } else {
    goHome();
  }
  requestAnimationFrame((t) => { last = t; frame(t); });
}

boot().catch((e) => {
  console.error(e);
  const t = document.getElementById('loader-text');
  if (t) t.textContent = 'Erreur au chargement : ' + (e && e.message ? e.message : e);
});
