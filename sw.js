// Service worker simples: rede primeiro, cache como reserva (para abrir sem rede na pista).
const CACHE = "kart-garagem-v57";
const BASE = ["./", "index.html", "css/style.css", "js/app.js", "js/config.js", "js/db.js", "js/db-local.js","js/xrk.js", "js/meteo.js", "js/nativo.js", "js/partilha.js", "js/setores.js", "js/pistas.js", "js/versao.js", "app.html", "js/manutencao.js", "icon.svg", "faixa.svg", "manifest.webmanifest"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || (url.origin !== location.origin && !["www.gstatic.com", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.host))) return;
  // Do próprio site, pede sempre a versão atual ao servidor (o GitHub Pages deixa o browser
  // guardar 10 minutos); sem rede, usa a cópia guardada.
  const pedido = url.origin === location.origin ? fetch(e.request.url, { cache: "no-cache", credentials: "same-origin" }) : fetch(e.request);
  e.respondWith(
    pedido
      .then((r) => {
        // O site mudou de endereço: uma página não pode receber uma resposta já redirecionada, por isso manda-se lá o browser.
        if (r.redirected && new URL(r.url).origin !== url.origin) return e.request.mode === "navigate" ? Response.redirect(r.url) : r;
        if (r.ok) { const copia = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copia)); }
        return r;
      })
      .catch(() => caches.match(e.request)),
  );
});
