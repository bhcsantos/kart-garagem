// Imagem para partilhar (JPEG) de uma volta ou de uma sessão: publicação (1080×1350) ou história (1080×1920). Desenhada no aparelho: nada sai daqui
// sem a pessoa a partilhar.

const L = 1080, M = 72; // largura, margem
const COR = { tinta: "#e7edf5", suave: "#9aa8b9", linha: "#2a3647", destaque: "#7fa8ec", ok: "#5cc98a", aviso: "#fbbf24", painel: "rgba(255,255,255,.055)" };
const FONTE = 'Barlow, "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';

/**
 * d: { titulo, sub, rotulo, tempo, melhor, extra, quadros: [[nome, valor, unidade]], tracado: [{x, y, vel}],
 *      grafico: { tipo: "velocidade", pontos: [[x, y]] } | { tipo: "voltas", voltas: [{n, ms}], melhorN }, tVolta, meteo, site, historia }
 */
export function desenharImagem(d) {
  // Na história, o Instagram tapa cerca de 250 px em cima e 340 em baixo: o conteúdo fica entre os dois.
  const A = d.historia ? 1920 : 1350, desce = d.historia ? 175 : 0, mais = d.historia ? 90 : 0;
  const cv = Object.assign(document.createElement("canvas"), { width: L, height: A });
  const c = cv.getContext("2d");
  // números e títulos grandes na letra condensada, como no site
  const letra = (px, peso = 400) => (c.font = `${Math.min(peso, 700)} ${px}px ${px >= 40 && peso >= 700 ? '"Barlow Condensed", ' : ""}${FONTE}`);
  /** Escreve sem passar da largura dada: encolhe a letra até caber. */
  const texto = (t, x, y, px, { peso = 400, cor = COR.tinta, lado = "left", max = L - 2 * M } = {}) => {
    let p = px;
    while (letra(p, peso) && c.measureText(t).width > max && p > 14) p -= 2;
    c.fillStyle = cor; c.textAlign = lado; c.fillText(t, x, y);
    return c.measureText(t).width;
  };
  const caixa = (x, y, w, h, r, cor) => { c.fillStyle = cor; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };

  // Fundo, com uma mancha de cor atrás do traçado
  const g = c.createLinearGradient(0, 0, L, A);
  g.addColorStop(0, "#0f1520"); g.addColorStop(1, "#17294d");
  c.fillStyle = g; c.fillRect(0, 0, L, A);
  const br = c.createRadialGradient(760, 700 + desce, 40, 760, 700 + desce, 560);
  br.addColorStop(0, "rgba(74,128,226,.20)"); br.addColorStop(1, "rgba(74,128,226,0)");
  c.fillStyle = br; c.fillRect(0, 0, L, A);
  xadrez(c, 0, 0, L, 24);
  if (d.historia) xadrez(c, 0, A - 24, L, 24);
  c.translate(0, desce);

  // Cabeçalho
  texto(d.titulo, M, 142, 84, { peso: 800, max: d.meteo ? 640 : L - 2 * M });
  texto(d.sub, M, 194, 32, { cor: COR.suave, max: d.meteo ? 640 : L - 2 * M });
  if (d.meteo) {
    texto(`${d.meteo.icone} ${d.meteo.temp}`, L - M, 136, 50, { peso: 600, lado: "right", max: 280 });
    texto(d.meteo.texto, L - M, 194, 28, { cor: COR.suave, lado: "right", max: 280 });
  }

  // Tempo em grande
  texto(d.rotulo.toUpperCase(), M, 292, 30, { peso: 700, cor: d.melhor ? COR.ok : COR.destaque });
  texto(d.tempo, M - 4, 452, 196, { peso: 800, cor: d.melhor ? COR.ok : COR.tinta });
  if (d.extra) texto(d.extra, M, 504, 32, { cor: COR.suave });

  // Quadros à esquerda e traçado à direita; sem telemetria, os quadros ocupam a largura toda
  const comMapa = d.tracado?.length > 20, topo = 548, alto = 440 + mais;
  const cols = comMapa ? 1 : 2, vao = 16, lin = Math.ceil(d.quadros.length / cols);
  const qw = comMapa ? 300 : (L - 2 * M - vao) / 2, qh = (alto - vao * (lin - 1)) / lin;
  d.quadros.forEach(([nome, valor, un], i) => {
    const x = M + (i % cols) * (qw + vao), y = topo + Math.floor(i / cols) * (qh + vao);
    caixa(x, y, qw, qh, 18, COR.painel);
    const base = y + qh / 2;
    texto(nome.toUpperCase(), x + 22, base - 12, 20, { peso: 600, cor: COR.suave, max: qw - 44 });
    const w = texto(valor, x + 22, base + 34, 48, { peso: 700, max: qw - 110 });
    if (un) texto(un, x + 32 + w, base + 32, 24, { cor: COR.suave, max: 90 });
  });
  if (comMapa) mapa(c, d.tracado, M + qw + 50, topo + 10, L - 2 * M - qw - 60, alto - 70, texto);

  // Gráfico em baixo
  const G = { x: M, y: 1068 + mais, w: L - 2 * M, h: 170 };
  if (d.grafico?.tipo === "velocidade") grafVelocidade(c, d.grafico.pontos, G, texto);
  else if (d.grafico?.voltas.length > 1) grafVoltas(c, d.grafico, G, texto, d.tVolta);

  // Assinatura
  if (d.logo) c.drawImage(d.logo, M, 1276 + mais, 46, 46);
  else xadrez(c, M, 1284 + mais, 32, 32, 8);
  texto("Kart EncheMais", M + (d.logo ? 60 : 46), 1310 + mais, 28, { peso: 700 });
  texto(d.site, L - M, 1310 + mais, 24, { cor: COR.suave, lado: "right", max: 600 });
  return cv;
}

function xadrez(c, x, y, w, h, q = 12) {
  c.fillStyle = "#e8ebef";
  for (let i = 0; i * q < w; i++) for (let j = 0; j * q < h; j++) if ((i + j) % 2 === 0) c.fillRect(x + i * q, y + j * q, q, q);
}

const corVel = (f) => `hsl(${Math.round(f * 130)},80%,52%)`;

function mapa(c, P, x, y, w, h, texto) {
  const xs = P.map((p) => p.x), ys = P.map((p) => p.y), vs = P.map((p) => p.vel);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), v0 = Math.min(...vs), v1 = Math.max(...vs);
  const e = Math.min(w / Math.max(x1 - x0, 1), h / Math.max(y1 - y0, 1));
  const X = (p) => x + (w - (x1 - x0) * e) / 2 + (p.x - x0) * e, Y = (p) => y + (h - (y1 - y0) * e) / 2 + (y1 - p.y) * e;
  c.lineCap = c.lineJoin = "round";
  c.strokeStyle = "rgba(0,0,0,.55)"; c.lineWidth = 24;
  c.beginPath(); P.forEach((p, i) => (i ? c.lineTo(X(p), Y(p)) : c.moveTo(X(p), Y(p)))); c.stroke();
  c.lineWidth = 13;
  for (let i = 1; i < P.length; i++) {
    c.strokeStyle = corVel((P[i].vel - v0) / Math.max(v1 - v0, 1));
    c.beginPath(); c.moveTo(X(P[i - 1]), Y(P[i - 1])); c.lineTo(X(P[i]), Y(P[i])); c.stroke();
  }
  c.fillStyle = "#fff"; c.strokeStyle = "#0d1014"; c.lineWidth = 5;
  c.beginPath(); c.arc(X(P[0]), Y(P[0]), 12, 0, 7); c.fill(); c.stroke();
  // Escala de cores
  const bx = x + w / 2 - 110, by = y + h + 42, g = c.createLinearGradient(bx, 0, bx + 220, 0);
  for (let k = 0; k <= 4; k++) g.addColorStop(k / 4, corVel(k / 4));
  c.fillStyle = g; c.beginPath(); c.roundRect(bx, by, 220, 10, 5); c.fill();
  texto(`${Math.round(v0)}`, bx - 14, by + 13, 24, { cor: COR.suave, lado: "right", max: 80 });
  texto(`${Math.round(v1)} km/h`, bx + 234, by + 13, 24, { cor: COR.suave, max: 130 });
}

function areaELinha(c, pts, base, topo) {
  const traco = () => { c.beginPath(); pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); };
  const g = c.createLinearGradient(0, topo, 0, base);
  g.addColorStop(0, "rgba(74,128,226,.38)"); g.addColorStop(1, "rgba(74,128,226,0)");
  traco(); c.lineTo(pts[pts.length - 1][0], base); c.lineTo(pts[0][0], base); c.closePath(); c.fillStyle = g; c.fill();
  traco(); c.strokeStyle = COR.destaque; c.lineWidth = 5; c.lineJoin = c.lineCap = "round"; c.stroke();
}

function grafVelocidade(c, P, G, texto) {
  texto("Velocidade ao longo da volta", G.x, G.y - 24, 26, { peso: 600, cor: COR.suave });
  const v1 = Math.max(...P.map((p) => p[1])), v0 = Math.min(...P.map((p) => p[1])) * 0.9, d1 = P[P.length - 1][0] || 1;
  c.strokeStyle = COR.linha; c.lineWidth = 2;
  c.beginPath(); c.moveTo(G.x, G.y + G.h); c.lineTo(G.x + G.w, G.y + G.h); c.stroke();
  areaELinha(c, P.map(([d, v]) => [G.x + (d / d1) * G.w, G.y + G.h - ((v - v0) / Math.max(v1 - v0, 1)) * G.h]), G.y + G.h, G.y);
}

/** Tempos por volta; as muito lentas ficam no fundo, para não esmagarem as outras (como no gráfico do site). */
function grafVoltas(c, { voltas, melhorN }, G, texto, tVolta) {
  texto("Tempos por volta (mais acima = mais rápida)", G.x, G.y - 24, 26, { peso: 600, cor: COR.suave });
  const ord = voltas.map((v) => v.ms).sort((a, b) => a - b), med = ord[Math.floor(ord.length / 2)];
  const normais = ord.filter((ms) => ms <= med * 1.08), lo = normais[0], hi = lo + Math.max(normais[normais.length - 1] - lo, 400) * 1.12;
  const x = (i) => G.x + 20 + (i / (voltas.length - 1)) * (G.w - 40), y = (ms) => G.y + 34 + ((Math.min(ms, hi) - lo) / (hi - lo)) * (G.h - 60);
  areaELinha(c, voltas.map((v, i) => [x(i), y(v.ms)]), G.y + G.h, G.y);
  const salto = Math.ceil(voltas.length / 18);
  voltas.forEach((v, i) => {
    const m = v.n === melhorN;
    c.beginPath(); c.arc(x(i), y(v.ms), m ? 13 : 8, 0, 7);
    c.fillStyle = m ? COR.ok : v.ms > hi ? COR.aviso : "#14213a"; c.fill();
    c.strokeStyle = m ? COR.ok : v.ms > hi ? COR.aviso : COR.destaque; c.lineWidth = 4; c.stroke();
    if (m) texto(tVolta(v.ms), Math.min(Math.max(x(i), G.x + 60), G.x + G.w - 60), y(v.ms) - 24, 28, { peso: 700, cor: COR.ok, lado: "center" });
    if (i % salto === 0) texto(String(v.n), x(i), G.y + G.h + 28, 22, { cor: COR.suave, lado: "center" });
  });
}

export const paraJpeg = (cv) => new Promise((ok, falha) => cv.toBlob((b) => (b ? ok(b) : falha(new Error("Não consegui criar a imagem."))), "image/jpeg", 0.92));

export const paraB64 = (blob) => new Promise((ok, falha) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(",") + 1));
  r.onerror = () => falha(r.error);
  r.readAsDataURL(blob);
});
