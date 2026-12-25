// Service worker do Joe (PWA).
// Estratégia: network-first para conteúdo do próprio site (mantém tudo sempre
// atualizado durante os testes) com fallback ao cache quando offline. As rotas
// /api NUNCA são cacheadas — os dados do CRM são sempre buscados na rede.
const CACHE = "b2bapp-v18";
const SHELL = ["./login", "./index.html", "./manifest.webmanifest", "./logo.png", "./icon-192.png", "./icon-512.png"];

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

// ── As notificações no celular (lib/push.ts) ─────────────────────────────────
// O servidor manda { titulo, texto, url, tag } cifrado; o navegador decifra e
// entrega aqui. A tag junta os avisos da mesma conversa do WhatsApp num só.
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { titulo: "JOE", texto: event.data ? event.data.text() : "" }; }
  const opcoes = { body: d.texto || "", icon: "/icon-192.png", badge: "/icon-mono-192.png", data: { url: typeof d.url === "string" ? d.url : "/app" }, lang: "pt-BR" };
  if (d.tag) { opcoes.tag = String(d.tag); opcoes.renotify = true; }
  event.waitUntil(self.registration.showNotification(d.titulo || "JOE", opcoes));
});

// Tocar no aviso: o JOE já aberto vai para o lugar dele (a tela recebe a mensagem);
// fechado, abre no endereço do aviso. Só endereços do próprio JOE.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let url = (event.notification.data && event.notification.data.url) || "/app";
  try { const u = new URL(url, self.location.origin); url = u.origin === self.location.origin ? u.pathname + u.search : "/app"; } catch (e) { url = "/app"; }
  event.waitUntil((async () => {
    const janelas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Só a janela do app (não a landing nem a página de uma proposta) sabe ir para o lugar do aviso.
    const ehApp = (u) => { const x = new URL(u); return x.origin === self.location.origin && (x.pathname === "/login" || x.pathname === "/app" || x.pathname.startsWith("/app/") || x.pathname.startsWith("/master-admin")); };
    for (const c of janelas) {
      if (!ehApp(c.url)) continue;
      try { await c.focus(); } catch (e) { /* o navegador não deixou focar */ }
      c.postMessage({ joePush: url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
