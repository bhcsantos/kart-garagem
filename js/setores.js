// Setores de uma sessão e volta teórica (a soma do melhor de cada setor). O registador só grava o tempo da volta
// inteira: os setores tiram-se da telemetria. Cada curva é um setor e cada reta entre curvas é outro.

// Medidas para um kartódromo (até 1 km); em pistas maiores crescem com o comprimento.
const RAIO_M = 90;      // só é curva o que roda mais apertado do que isto
const BORDA_M = 60;     // e começa e acaba onde o raio passa por aqui
const RETA_M = 35;      // entre duas curvas, uma reta a partir disto é um setor
const JUNTA_M = 20;     // intervalo entre duas partes grandes da mesma curva
const ANGULO = 20;      // uma curva vira pelo menos estes graus
const GRANDE = 45;      // graus de uma parte grande
const PASSO_M = 2;      // pontos do traçado
const LARGURA_M = 15;   // afastamento máximo ao cruzar a linha de um setor

const mediana = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];
const entre = (a, b, f) => a + (b - a) * f;

/** Amostras de uma volta com 1 s de folga de cada lado; t = 0 na meta, d = metros desde a meta. */
function preparar(T, v) {
  const passo = 1000 / T.hz, ini = (v.fim - v.ms - T.t0) / passo, fim = (v.fim - T.t0) / passo, P = [];
  if (ini < 0 || fim > T.n - 1) return null;
  let d = 0;
  for (let i = Math.max(0, Math.floor(ini) - T.hz); i <= Math.min(T.n - 1, Math.ceil(fim) + T.hz); i++) {
    if (P.length) d += (T.vel[i] + T.vel[i - 1]) / 72 / T.hz; // km/h × 10 -> m
    P.push({ t: (i - ini) / T.hz, d, vel: T.vel[i] / 10, x: T.x[i] / 10, y: T.y[i] / 10 });
  }
  const d0 = em(P, "t", 0).d, comp = em(P, "t", v.ms / 1000).d - d0;
  for (const p of P) p.d -= d0;
  return comp > 100 ? { n: v.n, s: v.ms / 1000, P, comp } : null;
}

/** Ponto interpolado onde P[campo] chega a [valor] (campo sempre a crescer). */
function em(P, campo, valor) {
  let lo = 1, hi = P.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (P[m][campo] < valor) lo = m + 1; else hi = m; }
  const a = P[lo - 1], b = P[lo], f = b[campo] > a[campo] ? Math.min(1, Math.max(0, (valor - a[campo]) / (b[campo] - a[campo]))) : 0;
  return { t: entre(a.t, b.t, f), d: entre(a.d, b.d, f), vel: entre(a.vel, b.vel, f), x: entre(a.x, b.x, f), y: entre(a.y, b.y, f) };
}

const graus = (r) => Math.abs((r * 180) / Math.PI);

/** Traçado fechado [[x, y], ...] em metros, em passos iguais a começar na meta: { pts, passo, comp }. */
function regular(xy) {
  const d = [0];
  for (let i = 1; i < xy.length; i++) d.push(d[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]));
  const P = xy.map((p, i) => ({ t: 0, vel: 0, d: d[i], x: p[0], y: p[1] })), comp = d[d.length - 1], n = Math.round(comp / PASSO_M);
  return { pts: Array.from({ length: n }, (_, k) => { const p = em(P, "d", (k * comp) / n); return [p.x, p.y]; }), passo: comp / n, comp };
}

/** Onde acaba cada setor (índice do ponto do traçado), pela mudança de direção. O último acaba na meta e não entra. */
function fimDosSetores({ pts, passo, comp }) {
  const n = pts.length, em = (k) => pts[(k + n) % n], J = Math.round(6 / passo), escala = Math.max(1, comp / 1000);
  const bruto = pts.map((p, k) => {
    const a = em(k - J), b = em(k + J), h = Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]);
    return Math.atan2(Math.sin(h), Math.cos(h)) / (J * passo); // curvatura (1/raio)
  });
  const K = bruto.map((_, k) => (bruto[(k + n - 1) % n] + bruto[k] + bruto[(k + 1) % n]) / 3);
  const partes = [];
  K.forEach((v, k) => {
    if (Math.abs(v) < 1 / (RAIO_M * escala)) return;
    const u = partes[partes.length - 1];
    if (u && u.lado === Math.sign(v) && (k - u.b) * passo <= 6) u.b = k; else partes.push({ lado: Math.sign(v), a: k, b: k });
  });
  for (const c of partes) c.graus = graus(K.slice(c.a, c.b + 1).reduce((s, v) => s + v * passo, 0));
  const curvas = [];
  for (const c of partes) {
    if (c.graus < ANGULO) continue;
    const u = curvas[curvas.length - 1];
    if (u && u.lado === c.lado && Math.min(u.graus, c.graus) >= GRANDE && (c.a - u.b) * passo <= JUNTA_M * escala) { u.b = c.b; u.graus += c.graus; } else curvas.push({ ...c });
  }
  const reta = (RETA_M * escala) / passo, fins = [];
  let antes = 0, larga = 0; // onde acabou a curva anterior (ou a meta), na borda e ao todo
  for (const c of curvas) {
    let { a, b } = c;
    const borda = Math.min(1 / (BORDA_M * escala), 0.9 * Math.max(...K.slice(a, b + 1).map(Math.abs)));
    while (Math.abs(K[a]) < borda) a++;
    while (Math.abs(K[b]) < borda) b--;
    if (antes > 0 && c.a - larga >= reta) fins.push(antes);
    if (antes > 0 || c.a >= reta) fins.push(a); // sem reta pelo meio, o setor muda onde começa a curva seguinte
    antes = b; larga = c.b;
  }
  if (antes > 0 && n - larga >= reta) fins.push(antes);
  return fins;
}

/** Traçado típico das voltas, quando não há o da pista. */
function tracadoDasVoltas(voltas) {
  const n = Math.round(mediana(voltas.map((L) => L.comp)) / PASSO_M);
  const xy = Array.from({ length: n + 1 }, (_, k) => { const p = voltas.map((L) => em(L.P, "d", (L.comp * k) / n)); return [mediana(p.map((q) => q.x)), mediana(p.map((q) => q.y))]; });
  return regular(xy);
}

/** Linhas perpendiculares ao traçado no fim de cada setor (o último acaba na meta e não leva linha). */
function linhasDe({ pts, comp }, fins) {
  const n = pts.length;
  return fins.map((k) => {
    const [x, y] = pts[k], a = pts[(k + n - 2) % n], b = pts[(k + 2) % n];
    return { f: k / n, x, y, rumo: Math.atan2(b[1] - a[1], b[0] - a[0]), d: (k / n) * comp };
  });
}

/**
 * Só o resultado da análise de um traçado [[x, y], ...] (metros a partir da meta): comprimento e fim de cada setor
 * "x,y,rumo,distância" (dm, dm, graus, m), nos dois sentidos, porque a saída de uma curva muda com o sentido.
 */
export function analisarTracado(xy) {
  const um = (l) => { const tr = regular(l); return linhasDe(tr, fimDosSetores(tr)).map((g) => [g.x * 10, g.y * 10, (g.rumo * 180) / Math.PI, g.d].map(Math.round).join()).join(";"); };
  return { c: Math.round(regular(xy).comp), s: um(xy), r: um([...xy].reverse()) };
}

/** Dos setores já analisados, os da pista que bate certo com a volta (sítio, comprimento e passagem em cada linha). */
export function reconhecerPista(pistas, T, L) {
  const kx = 111320 * Math.cos((T.lat0 * Math.PI) / 180);
  let melhor = null;
  for (const p of pistas || []) {
    const dx = (p.lon - T.lon0) * kx, dy = (p.lat - T.lat0) * 110574, dif = Math.abs(p.c / L.comp - 1);
    if (Math.hypot(dx, dy) > 3000 || dif > 0.06) continue;
    for (const texto of [p.s, p.r]) {
      if (!texto) continue;
      const linhas = texto.split(";").map((g) => { const [x, y, r, d] = g.split(",").map(Number); return { f: d / p.c, x: x / 10 + dx, y: y / 10 + dy, rumo: (r * Math.PI) / 180 }; });
      const erros = [{ f: 0, x: dx, y: dy }, ...linhas].map((g) => { const q = em(L.P, "d", L.comp * g.f); return Math.hypot(q.x - g.x, q.y - g.y); });
      const e = erros.reduce((a, b) => a + b, 0) / erros.length;
      if (e < 25 && Math.max(...erros) < 60 && (!melhor || e + dif * 500 < melhor.e)) melhor = { e: e + dif * 500, linhas };
    }
  }
  return melhor?.linhas || null;
}

/** Tempo a que a volta cruza cada linha, ou null se falhar alguma (ex.: cortou a pista). */
function cruzamentos(L, linhas) {
  const ts = [0];
  for (const g of linhas) {
    let t = null;
    for (let i = 1; i < L.P.length && t == null; i++) {
      const a = L.P[i - 1], b = L.P[i];
      if (Math.abs(b.d / L.comp - g.f) > 0.06) continue;
      const sa = (a.x - g.x) * g.ux + (a.y - g.y) * g.uy, sb = (b.x - g.x) * g.ux + (b.y - g.y) * g.uy;
      if (sa < 0 && sb >= 0 && Math.abs((b.y - g.y) * g.ux - (b.x - g.x) * g.uy) < LARGURA_M) t = entre(a.t, b.t, sa / (sa - sb));
    }
    if (t == null || t <= ts[ts.length - 1]) return null;
    ts.push(t);
  }
  return [...ts, L.s];
}

/**
 * T: telemetria já descodificada; numeros: voltas completas que contam; pistas: setores já analisados perto desta sessão.
 * Devolve { conhecida, voltas: [{ n, s, tempos }], melhores: [{ s, n }], teorica, melhor, traco } (tempos em segundos) ou null.
 */
export function calcularSetores(T, numeros, pistas = []) {
  const quero = new Set(numeros);
  const todas = T.voltas.filter((v) => quero.has(v.n) && v.ms > 0).map((v) => preparar(T, v)).filter(Boolean);
  if (todas.length < 3) return null;
  const tMed = mediana(todas.map((L) => L.s)), cMed = mediana(todas.map((L) => L.comp));
  // Voltas cortadas não contam; as muito lentas contam para os setores, mas não para o traçado.
  const boas = todas.filter((L) => L.s > tMed * 0.9 && Math.abs(L.comp / cMed - 1) < 0.05);
  const tipicas = boas.filter((L) => L.s < tMed * 1.08);
  if (tipicas.length < 3) return null;
  const ref = tipicas.reduce((a, L) => (L.s < a.s ? L : a));
  const tr = tracadoDasVoltas(tipicas), n = tr.pts.length, conhecida = reconhecerPista(pistas, T, ref);
  const linhas = (conhecida || linhasDe(tr, fimDosSetores(tr))).map((g) => ({ ...g, ux: Math.cos(g.rumo), uy: Math.sin(g.rumo) }));
  if (!linhas.length) return null;
  const voltas = boas.map((L) => {
    const ts = cruzamentos(L, linhas);
    return ts && { n: L.n, s: L.s, tempos: ts.slice(1).map((t, i) => t - ts[i]) };
  }).filter(Boolean);
  const melhor = voltas.find((v) => v.n === ref.n);
  if (voltas.length < 3 || !melhor) return null;
  const melhores = linhas.concat(0).map((_, i) => voltas.reduce((a, v) => (!a || v.tempos[i] < a.s ? { s: v.tempos[i], n: v.n } : a), null));
  // No mapa, cada setor acaba no ponto do traçado mais perto da sua linha.
  const perto = (g) => { let m = 0, dm = Infinity; for (let k = Math.max(1, Math.floor((g.f - 0.06) * n)); k <= Math.min(n - 1, (g.f + 0.06) * n); k++) { const q = Math.hypot(tr.pts[k][0] - g.x, tr.pts[k][1] - g.y); if (q < dm) [m, dm] = [k, q]; } return m; };
  const cortes = [0, ...linhas.map(perto), n];
  const traco = cortes.slice(1).map((f, i) => Array.from({ length: Math.max(1, f - cortes[i] + 1) }, (_, k) => tr.pts[(cortes[i] + k) % n]));
  return { conhecida: !!conhecida, voltas, melhores, teorica: melhores.reduce((a, m) => a + m.s, 0), melhor, traco };
}
