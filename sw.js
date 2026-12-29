// Service worker: o site abre logo com a cópia guardada, sem esperar pela rede. A cada publicação muda o nome da
// CACHE: o browser dá por isso ao abrir, guarda os ficheiros novos por trás e usa-os na abertura seguinte.
const CACHE = "kart-garagem-v59";
const EXTERNOS = "kart-externos-1"; // Firebase e letras: endereços com versão, nunca mudam
const BASE = ["./", "index.html", "css/style.css", "js/app.js", "js/config.js", "js/db.js", "js/db-local.js","js/xrk.js", "js/meteo.js", "js/nativo.js", "js/partilha.js", "js/setores.js", "js/pistas.js", "js/versao.js", "app.html", "js/manutencao.js", "icon.svg", "faixa.svg", "manifest.webmanifest"];
const FIREBASE = ["app", "auth", "firestore"].map((m) => `https://www.gstatic.com/firebasejs/10.12.2/firebase-${m}.js`);
const daBase = new Set(BASE.map((f) => new URL(f, location).href));

self.addEventListener("install", (e) => {
  // "reload": do servidor e não da cópia de 10 minutos do browser, para não misturar versões.
  const base = caches.open(CACHE).then((c) => c.addAll(BASE.map((f) => new Request(f, { cache: "reload" }))));
  const externos = caches.open(EXTERNOS).then((c) => Promise.all(FIREBASE.map(async (u) => await c.match(u) || c.add(u)))).catch(() => {});
  e.waitUntil(Promise.all([base, externos]).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== EXTERNOS).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const guardar = (nome, pedido, r) => { if (r.ok) { const copia = r.clone(); caches.open(nome).then((c) => c.put(pedido, copia)).catch(() => {}); } return r; };
async function primeiroGuardado(nome, pedido, chave = pedido) {
  return await (await caches.open(nome)).match(chave) || guardar(nome, chave, await fetch(pedido));
}
/** Páginas e imagens fora da BASE (ajuda, privacidade…): rede primeiro, cópia guardada sem rede. */
async function primeiroRede(pedido, url) {
  try {
    const r = await fetch(pedido.url, { cache: "no-cache", credentials: "same-origin" });
    // O site mudou de endereço: uma página não pode receber uma resposta já redirecionada, por isso manda-se lá o browser.
    if (r.redirected && new URL(r.url).origin !== url.origin) return pedido.mode === "navigate" ? Response.redirect(r.url) : r;
    return guardar(CACHE, pedido, r);
  } catch (e) {
    const c = await caches.match(pedido);
    if (c) return c;
    throw e;
  }
}
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (["www.gstatic.com", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.host)) return e.respondWith(primeiroGuardado(EXTERNOS, e.request));
  if (url.origin !== location.origin) return;
  const semPergunta = url.origin + url.pathname;
  e.respondWith(daBase.has(semPergunta) ? primeiroGuardado(CACHE, e.request, semPergunta) : primeiroRede(e.request, url));
});
