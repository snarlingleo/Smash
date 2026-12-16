/* =====================================================
   Cube Smash 3D : Service Worker
   - Précache des fichiers locaux (chemins relatifs)
   - Cache d'exécution pour Three.js (CDN) : stale-while-revalidate
   - Mise à jour automatique : changer VERSION à chaque déploiement
   ===================================================== */

const VERSION = 'v1.0.0';
const CACHE_STATIC = `cubesmash-static-${VERSION}`;
const CACHE_RUNTIME = `cubesmash-runtime-${VERSION}`;

// Fichiers locaux, résolus par rapport à l'emplacement du SW (compatible sous-dossier GitHub Pages)
const LOCAL_ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './src/main.js',
  './src/engine/SceneManager.js',
  './src/engine/VoxelGrid.js',
  './src/engine/CannonManager.js',
  './src/engine/AudioSynth.js',
  './src/game/LevelGenerator.js',
  './src/game/SaveManager.js',
  './src/ui/HUDManager.js'
];

// Dépendances CDN à précacher pour le mode hors-ligne
const CDN_ASSETS = [
  'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js'
];

// Installation : précache tolérant (un fichier manquant n'empêche pas l'installation)
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_STATIC);
    await Promise.all(LOCAL_ASSETS.map(async (url) => {
      try { await cache.add(new Request(url, { cache: 'reload' })); }
      catch (e) { /* fichier non disponible : ignoré */ }
    }));
    await Promise.all(CDN_ASSETS.map(async (url) => {
      try {
        const res = await fetch(url, { mode: 'cors' });
        if (res.ok) await cache.put(url, res);
      } catch (e) { /* CDN indisponible à l'installation */ }
    }));
    // Pas de skipWaiting automatique : la page déclenche l'activation via SKIP_WAITING
    // (la première installation s'active quand même immédiatement, faute de contrôleur actif).
  })());
});

// Activation : nettoyage des anciens caches et prise de contrôle immédiate
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter((k) => k.startsWith('cubesmash-') && k !== CACHE_STATIC && k !== CACHE_RUNTIME)
          .map((k) => caches.delete(k))
    );
    if (self.registration.navigationPreload) {
      try { await self.registration.navigationPreload.enable(); } catch (e) {}
    }
    await self.clients.claim();
  })());
});

// Message depuis la page pour activer immédiatement la nouvelle version
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// Stratégies de récupération
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!url.protocol.startsWith('http')) return;

  const sameOrigin = url.origin === self.location.origin;
  const isCdn = /(^|\.)(jsdelivr\.net|esm\.sh|unpkg\.com)$/.test(url.hostname);
  if (!sameOrigin && !isCdn) return;

  // Navigation : réseau d'abord (avec preload), repli sur le cache hors-ligne
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const preload = await event.preloadResponse;
        if (preload) return preload;
        const fresh = await fetch(req);
        const cache = await caches.open(CACHE_STATIC);
        cache.put('./index.html', fresh.clone());
        return fresh;
      } catch (e) {
        return (await caches.match('./index.html')) || (await caches.match('./')) ||
               new Response('Hors-ligne', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  // Autres ressources : stale-while-revalidate
  event.respondWith((async () => {
    const cached = await caches.match(req);
    const network = fetch(req).then(async (res) => {
      if (res && (res.ok || res.type === 'opaque')) {
        const cache = await caches.open(sameOrigin ? CACHE_STATIC : CACHE_RUNTIME);
        cache.put(req, res.clone());
      }
      return res;
    }).catch(() => null);

    if (cached) { event.waitUntil(network); return cached; }
    const res = await network;
    return res || new Response('', { status: 504, statusText: 'Hors-ligne' });
  })());
});
