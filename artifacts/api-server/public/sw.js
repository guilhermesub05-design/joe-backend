// Service worker do B2B App (PWA).
// Estratégia: network-first para conteúdo do próprio site (mantém tudo sempre
// atualizado durante os testes) com fallback ao cache quando offline. As rotas
// /api NUNCA são cacheadas — os dados do CRM são sempre buscados na rede.
const CACHE = "b2bapp-v1";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./logo.png", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Só cuida do próprio domínio; CDNs e terceiros passam direto.
  if (url.origin !== self.location.origin) return;
  // Nunca intercepta a API — dados do CRM sempre vêm da rede.
  if (url.pathname.startsWith("/api")) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        caches.match(req).then((cached) => {
          if (cached) return cached;
          // Offline: só devolve o shell (index.html) para navegações de página,
          // nunca para assets (evita servir HTML no lugar de imagem/script).
          if (req.mode === "navigate") return caches.match("./index.html");
          return Response.error();
        }),
      ),
  );
});
