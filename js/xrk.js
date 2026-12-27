// Leitura dos ficheiros do registador (sessões .xrz/.hrz, resumos .xri,
// summary1.csv e contadores _odo_.bin). Funciona no browser e no Node 18+.
// Só lê ficheiros: nunca escreve nada no aparelho.

const latin1 = new TextDecoder("latin1");

/** Descomprime (zlib) se o ficheiro vier comprimido; senão devolve-o igual. Se o ficheiro estiver
 *  cortado (o registador desligou-se antes de o fechar), aproveita o que lá está: { buf, cortado }. */
export async function inflar(u8) {
  if (u8[0] !== 0x78) return { buf: u8, cortado: false };
  const partes = [];
  let n = 0, cortado = false;
  const leitor = new Blob([u8]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  try {
    for (let r; !(r = await leitor.read()).done;) { partes.push(r.value); n += r.value.length; }
  } catch (e) {
    if (!n) throw new Error("ficheiro ilegível", { cause: e });
    cortado = true;
  }
  const buf = new Uint8Array(n);
  let i = 0;
  for (const p of partes) { buf.set(p, i); i += p.length; }
  return { buf, cortado };
}

const str0 = (u8) => {
  const z = u8.indexOf(0);
  return latin1.decode(z >= 0 ? u8.subarray(0, z) : u8);
};

/** Registos `<hTAG LEN F> payload <TAG SUM>` cuja soma de controlo confere. */
export function* registos(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let i = 0;
  const n = u8.length;
  while (i + 12 <= n) {
    i = u8.indexOf(0x3c, i);
    if (i < 0 || i + 12 > n) return;
    if (u8[i + 1] !== 0x68 || u8[i + 11] !== 0x3e) { i++; continue; }
    const len = dv.getUint32(i + 6, true);
    const s = i + 12, e = s + len;
    i = s; // continua a procurar depois do cabeçalho (como o protótipo)
    if (len > 50_000_000 || e + 8 > n) continue;
    if (u8[e] !== 0x3c || u8[e + 7] !== 0x3e) continue;
    let ok = true;
    for (let k = 0; k < 4; k++) if (u8[e + 1 + k] !== u8[s - 10 + k]) { ok = false; break; }
    if (!ok) continue;
    let soma = 0;
    for (let k = s; k < e; k++) soma += u8[k];
    if ((soma & 0xffff) !== dv.getUint16(e + 5, true)) continue;
    const tag = latin1.decode(u8.subarray(s - 10, s - 6)).replace(/[\0 ]+$/, "");
    yield [tag, u8.subarray(s, e)];
  }
}

/** Voltas completas (segmento 0) e metadados de uma sessão. */
export async function lerSessao(u8, comTelemetria = false) {
  const { buf, cortado } = await inflar(u8);
  const telemetria = comTelemetria ? lerTelemetria(buf) : null;
  const voltas = new Map();
  const meta = {};
  for (const [tag, p] of registos(buf)) {
    if (tag === "LAP" && p.length >= 8 && p[1] === 0) {
      const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
      const n = dv.getUint16(2, true), ms = dv.getUint32(4, true);
      voltas.set(`${n}:${ms}`, [n, ms]);
    } else if (["RCR", "VEH", "TMD", "TMT"].includes(tag) && !(tag in meta)) {
      meta[tag] = str0(p);
    } else if (tag === "TRK" && !("TRK" in meta)) {
      meta.TRK = str0(p.subarray(0, 32));
    }
  }
  const lista = [...voltas.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { voltas: classificar(lista), meta, telemetria, cortado: cortado ? u8.length : 0 };
}

/** Convenção do registador: 1.ª volta = saída, última = entrada, o resto completas. */
export function classificar(lista) {
  return lista.map(([n, ms], i) => ({
    n, ms, tipo: i === 0 ? "saida" : i === lista.length - 1 ? "entrada" : "completa",
  }));
}

/** Resumo .xri: pares `chave=valor|` -> objeto. */
export function lerXri(u8) {
  const txt = latin1.decode(u8);
  const d = {};
  for (const m of txt.matchAll(/([A-Za-z_0-9]+)=([^|\r\n]*)\|/g)) if (!(m[1] in d)) d[m[1]] = m[2];
  return d;
}

/** summary1.csv -> { a_NNNN: {coluna: valor} } */
export function lerResumoCsv(texto) {
  const linhas = texto.split(/\r?\n/).filter(Boolean);
  if (!linhas.length) return {};
  const cab = linhas[0].split(",");
  const out = {};
  for (const l of linhas.slice(1)) {
    const v = l.split(",");
    const r = Object.fromEntries(cab.map((c, i) => [c, v[i] ?? ""]));
    if (r.name) out[r.name.replace(/\.[^.]+$/, "")] = r;
  }
  return out;
}

/** _odo_.bin: registos de 64 bytes: nome[16], segundos u32 @16, metros u32 @20.
 *  Unidades deduzidas (segundos/metros), a confirmar no menu do aparelho. */
export function lerContadores(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  for (let i = 0; i + 64 <= u8.length; i += 64) {
    const nome = str0(u8.subarray(i, i + 16));
    if (!nome || nome === "Fuel Used") continue;
    out.push({ nome, segundos: dv.getUint32(i + 16, true), metros: dv.getUint32(i + 20, true) });
  }
  return out;
}

const iso = (d) => {
  const p = (d || "").split("/");
  return p.length === 3 ? `${p[2]}-${p[1].padStart(2, "0")}-${p[0].padStart(2, "0")}` : d || "";
};
const int = (v) => (v === undefined || v === "" || isNaN(+v) ? null : Math.trunc(+v));

/** Junta tudo o que se sabe de uma sessão num documento. */
export function montarSessao(id, { sessao, xri = {}, resumo = {} }) {
  const voltas = sessao?.voltas || [];
  const meta = sessao?.meta || {};
  const completas = voltas.filter((v) => v.tipo === "completa");
  const melhor = completas.reduce((a, v) => (!a || v.ms < a.ms ? v : a), null);
  const vmax = parseFloat(xri.maxvel);
  // Coordenadas da pista (graus × 10^7 no .xri); servem para juntar AUTO_TRACK à pista certa.
  const lat = int(xri.track_lat_0 ?? resumo.track_lat_0), lon = int(xri.track_lon_0 ?? resumo.track_lon_0);
  const temGps = lat && lon && Math.abs(lat) <= 900000000 && Math.abs(lon) <= 1800000000;
  return {
    id,
    data: iso(xri.date || resumo.date),
    hora: xri.hour || resumo.hour || "",
    pista: xri.track_name || resumo.track_name || meta.TRK || "",
    piloto: xri.pilota || resumo.pilota || meta.RCR || "",
    veiculo: xri.veicolo || resumo.veicolo || meta.VEH || "",
    nVoltas: voltas.length || int(xri.nlap ?? resumo.nlap) || 0,
    melhorMs: melhor ? melhor.ms : int(xri.best ?? resumo.best),
    melhorVolta: melhor ? melhor.n : int(xri.nbest ?? resumo.nbest),
    mediaMs: completas.length ? Math.round(completas.reduce((s, v) => s + v.ms, 0) / completas.length) : null,
    duracaoMs: int(xri.test_dur ?? resumo.test_dur) || null,
    velMax: isFinite(vmax) && vmax > 0 && vmax < 400 ? vmax : null,
    latPista: temGps ? lat / 1e7 : null,
    lonPista: temGps ? lon / 1e7 : null,
    temDados: voltas.length > 0,
    voltas,
  };
}

/** Recebe uma lista de File/{name, bytes} e devolve sessões e contadores. */
export async function importarFicheiros(ficheiros, progresso = () => {}) {
  const porId = {};
  let resumo = {};
  let contadores = null;
  const get = (id) => (porId[id] ||= {});
  let i = 0;
  const falhadas = new Set(); // ficheiros que não se conseguiram ler: não estragam os outros e voltam a pedir-se
  for (const f of ficheiros) {
    progresso(++i, ficheiros.length, f.name);
    const nome = f.name.split(/[\\/]/).pop();
    // f.bytes: dados já lidos (Node/app nativa). Atenção: File.bytes também existe como método no browser.
    const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(await f.arrayBuffer());
    const m = nome.match(/^(a_\d+)\.(xrz|hrz|xri)$/i);
    if (m) {
      const ext = m[2].toLowerCase();
      if (ext === "xri") get(m[1]).xri = lerXri(bytes);
      else {
        try { get(m[1]).sessao = await lerSessao(bytes, true); }
        catch (e) { console.error(nome, e); falhadas.add(m[1]); }
      }
    } else if (/summary\d*\.csv$/i.test(nome)) {
      resumo = { ...resumo, ...lerResumoCsv(latin1.decode(bytes)) };
    } else if (/_odo_\.bin$/i.test(nome)) {
      contadores = lerContadores(bytes);
    }
  }
  const ids = new Set([...Object.keys(porId), ...Object.keys(resumo)]);
  const sessoes = [...ids].sort().map((id) => montarSessao(id, { ...porId[id], resumo: resumo[id] }));
  const telemetria = Object.fromEntries(Object.entries(porId).filter(([, v]) => v.sessao?.telemetria).map(([id, v]) => [id, v.sessao.telemetria]));
  const lidas = new Set(Object.keys(porId).filter((id) => porId[id].sessao)); // com o ficheiro de dados lido, não só o resumo
  const cortadas = Object.fromEntries([...lidas].filter((id) => porId[id].sessao.cortado).map((id) => [id, porId[id].sessao.cortado])); // tamanho do ficheiro
  return { sessoes, contadores, telemetria, lidas, falhadas, cortadas };
}

/* ------------------------------------------------------------ telemetria */
// Amostras no meio do ficheiro: "(S" t:u32 canal:u16 valor ")" e
// "(M" t:u32 canal:u16 n:u16 valores ")" (n valores seguidos, ao ritmo do canal).
// Canais (CHS, 112 bytes): índice u16 @0, nome @24, tipo @12, período µs @64, tamanho @72.
// GPS (registos de 56 bytes): t ms @0, posição ECEF cm @16/@20/@24, velocidade cm/s @32/@36/@40.

const HZ_TELEM = 10;

function canais(buf) {
  const out = {};
  for (const [tag, p] of registos(buf)) {
    if (tag !== "CHS" || p.length < 76) continue;
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    const i = dv.getUint16(0, true);
    out[i] = { nome: str0(p.subarray(24, 32)), tipo: p[12], periodo: dv.getUint32(64, true), tamanho: dv.getUint32(72, true) };
  }
  return out;
}

function meioFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

/** Lê as amostras dos canais pedidos: { nome: [[t, valor], ...] }. */
function amostras(buf, chs, nomes) {
  const quero = {};
  for (const [i, c] of Object.entries(chs)) if (nomes.includes(c.nome) && c.tamanho === 2) quero[i] = c;
  const out = Object.fromEntries(nomes.map((n) => [n, []]));
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = buf.length;
  const valor = (c, k) => (c.tipo === 0x0f ? dv.getUint16(k, true) : meioFloat(dv.getUint16(k, true)));
  let i = 0;
  while ((i = buf.indexOf(0x28, i)) >= 0 && i + 10 < n) {
    const k = buf[i + 1];
    if (k === 0x53 || k === 0x4d) {
      const t = dv.getUint32(i + 2, true), ch = dv.getUint16(i + 6, true), c = quero[ch];
      if (c) {
        if (k === 0x53 && buf[i + 10] === 0x29) { out[c.nome].push([t, valor(c, i + 8)]); i += 11; continue; }
        if (k === 0x4d) {
          const cnt = dv.getUint16(i + 8, true), fim = i + 10 + cnt * 2;
          if (fim < n && buf[fim] === 0x29) {
            const passo = c.periodo / 1000;
            for (let j = 0; j < cnt; j++) out[c.nome].push([t + j * passo, valor(c, i + 10 + j * 2)]);
            i = fim + 1; continue;
          }
        }
      }
    }
    i++;
  }
  return out;
}

/** Média das amostras perto de t (janela ± meia amostra de telemetria); avança o cursor. */
function amostrador(lista) {
  let j = 0;
  return (t, meia = 500 / HZ_TELEM) => {
    while (j < lista.length && lista[j][0] < t - meia) j++;
    let s = 0, k = 0;
    for (let m = j; m < lista.length && lista[m][0] < t + meia; m++) if (isFinite(lista[m][1])) { s += lista[m][1]; k++; }
    return k ? s / k : NaN;
  };
}

function ecefParaGeo(x, y, z) {
  const a = 6378137, e2 = 6.69437999014e-3, b = a * Math.sqrt(1 - e2), ep2 = (a * a - b * b) / (b * b);
  const p = Math.hypot(x, y), th = Math.atan2(z * a, p * b);
  const lat = Math.atan2(z + ep2 * b * Math.sin(th) ** 3, p - e2 * a * Math.cos(th) ** 3);
  const N = a / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  return [lat * 180 / Math.PI, Math.atan2(y, x) * 180 / Math.PI, p / Math.cos(lat) - N]; // altitude (elipsoide)
}

const b64 = (ta) => {
  const u8 = new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};
export const deB64 = (s, Tipo) => {
  const bin = atob(s), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Tipo(u8.buffer);
};

/** Tira os picos impossíveis da velocidade do GPS (km/h × 10), no próprio array. Acontecem no primeiro segundo,
 *  enquanto o GPS arranca; a meio só se corta um salto de mais de 30 km/h que volta para trás em menos de 1 s. */
export function limparVel(vel, hz = HZ_TELEM) {
  const salto = (i) => Math.abs(vel[i] - vel[i - 1]);
  let ini = 0;
  for (let i = 1; i <= Math.min(2 * hz, vel.length - 1); i++) if (salto(i) > 120) ini = i; // 12 km/h em 0,1 s: nenhum kart faz isto
  vel.fill(vel[ini], 0, ini);
  for (let i = ini + 1; i < vel.length; i++) {
    if (vel[i] - vel[i - 1] <= 300) continue;
    let j = i + 1;
    while (j < vel.length && j - i < hz && vel[j - 1] - vel[j] <= 300) j++;
    if (j >= vel.length || vel[j - 1] - vel[j] <= 300) continue;
    const a = vel[i - 1], b = vel[j], n = j - i + 1;
    for (let k = i; k < j; k++) vel[k] = Math.round(a + ((b - a) * (k - i + 1)) / n);
    i = j;
  }
  return vel;
}

/** Telemetria resumida a 10 Hz, pronta a guardar (canais em base64), ou null. */
export function lerTelemetria(buf) {
  const gps = [];
  const voltas = new Map();
  for (const [tag, p] of registos(buf)) {
    if (tag === "GPS" && p.length >= 44) {
      const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
      gps.push([dv.getUint32(0, true), dv.getInt32(16, true), dv.getInt32(20, true), dv.getInt32(24, true),
        dv.getInt32(32, true), dv.getInt32(36, true), dv.getInt32(40, true)]);
    } else if (tag === "LAP" && p.length >= 20 && p[1] === 0) {
      const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
      voltas.set(dv.getUint16(2, true), [dv.getUint16(2, true), dv.getUint32(4, true), dv.getUint32(16, true)]);
    }
  }
  if (gps.length < 20) return null;
  gps.sort((a, b) => a[0] - b[0]);
  const chs = canais(buf);
  const am = amostras(buf, chs, ["RPM", "AccX", "AccY", "GyrZ", "T1", "T2", "LogT", "VBIn"]);
  const rpmEm = amostrador(am.RPM), axEm = amostrador(am.AccX), ayEm = amostrador(am.AccY), gzEm = amostrador(am.GyrZ);
  // Temperaturas externas: só se o sensor estiver ligado (sem sensor vêm como -infinito).
  const comTemp = (l) => l.some(([, v]) => isFinite(v) && v > -40 && v < 1000);
  const temps = ["T1", "T2"].filter((k) => comTemp(am[k]));
  const tEm = Object.fromEntries(temps.map((k) => [k, amostrador(am[k].filter(([, v]) => isFinite(v)))]));
  const media = (l) => { const v = l.map((x) => x[1]).filter(isFinite); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const geo = gps.map((g) => ecefParaGeo(g[1] / 100, g[2] / 100, g[3] / 100));
  const lat0 = geo.reduce((s, g) => s + g[0], 0) / geo.length, lon0 = geo.reduce((s, g) => s + g[1], 0) / geo.length;
  const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110574;
  // Grelha regular a 10 Hz entre a primeira e a última posição GPS.
  const t0 = gps[0][0], n = Math.floor((gps[gps.length - 1][0] - t0) / (1000 / HZ_TELEM)) + 1;
  const vel = new Uint16Array(n), rpm = new Uint16Array(n), x = new Int16Array(n), y = new Int16Array(n);
  const ax = new Int8Array(n), ay = new Int8Array(n), gz = new Int16Array(n), alt = new Int16Array(n);
  const tc = Object.fromEntries(temps.map((k) => [k, new Int16Array(n)]));
  const altRef = Math.round(geo.reduce((s, g) => s + g[2], 0) / geo.length);
  let g = 0;
  const lim = (v, a, b) => Math.max(a, Math.min(b, Math.round(v)));
  for (let i = 0; i < n; i++) {
    const t = t0 + i * (1000 / HZ_TELEM);
    while (g + 1 < gps.length && gps[g + 1][0] <= t) g++;
    const A = gps[g], B = gps[Math.min(g + 1, gps.length - 1)];
    const f = B[0] > A[0] ? Math.min(1, Math.max(0, (t - A[0]) / (B[0] - A[0]))) : 0;
    const mix = (k) => A[k] + (B[k] - A[k]) * f;
    const ga = geo[g], gb = geo[Math.min(g + 1, geo.length - 1)];
    vel[i] = lim(Math.hypot(mix(4), mix(5), mix(6)) * 0.36, 0, 65535);          // km/h × 10
    x[i] = lim(((ga[1] + (gb[1] - ga[1]) * f) - lon0) * kx * 10, -32767, 32767); // decímetros
    y[i] = lim(((ga[0] + (gb[0] - ga[0]) * f) - lat0) * ky * 10, -32767, 32767);
    const r = rpmEm(t); rpm[i] = isFinite(r) ? lim(r, 0, 65535) : 0;
    const vx = axEm(t), vy = ayEm(t);
    ax[i] = isFinite(vx) ? lim(vx * 50, -127, 127) : 0;                          // g × 50
    ay[i] = isFinite(vy) ? lim(vy * 50, -127, 127) : 0;
    const w = gzEm(t); gz[i] = isFinite(w) ? lim(w * 10, -32767, 32767) : 0;           // °/s × 10
    alt[i] = lim(((ga[2] + (gb[2] - ga[2]) * f) - altRef) * 10, -32767, 32767);    // decímetros
    for (const k of temps) { const v = tEm[k](t, 1000); tc[k][i] = isFinite(v) ? lim(v * 10, -32767, 32767) : -32768; } // °C × 10
  }
  limparVel(vel);
  // Resumo por volta (vai para o documento da sessão).
  const porVolta = {};
  for (const [nv, ms, fim] of voltas.values()) {
    const i0 = Math.max(0, Math.round((fim - ms - t0) / (1000 / HZ_TELEM))), i1 = Math.min(n - 1, Math.round((fim - t0) / (1000 / HZ_TELEM)));
    if (i1 - i0 < 10) continue;
    let vmax = 0, vmin = Infinity, rmax = 0;
    for (let i = i0; i <= i1; i++) { vmax = Math.max(vmax, vel[i]); vmin = Math.min(vmin, vel[i]); rmax = Math.max(rmax, rpm[i]); }
    porVolta[nv] = { vmax: vmax / 10, vmin: vmin / 10, rpmMax: rmax };
  }
  const tMed = media(am.LogT), vBat = am.VBIn.map((x) => x[1]).filter(isFinite);
  return {
    v: 2, hz: HZ_TELEM, t0, n, lat0, lon0,
    voltas: [...voltas.values()].sort((a, b) => a[0] - b[0]).map(([n, ms, fim]) => ({ n, ms, fim })),
    vel: b64(vel), rpm: b64(rpm), x: b64(x), y: b64(y), ax: b64(ax), ay: b64(ay),
    gz: b64(gz), alt: b64(alt), altRef,
    ...Object.fromEntries(temps.map((k) => [k.toLowerCase(), b64(tc[k])])),
    resumo: {
      porVolta,
      tempAparelho: tMed != null && tMed > -40 && tMed < 90 ? Math.round(tMed * 10) / 10 : null,
      bateriaV: vBat.length ? Math.round(Math.min(...vBat) / 10) / 100 : null,
      sensoresTemp: temps,
    },
  };
}

