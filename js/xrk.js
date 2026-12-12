// Leitura dos ficheiros do registador (sessões .xrz/.hrz, resumos .xri,
// summary1.csv e contadores _odo_.bin). Funciona no browser e no Node 18+.
// Só lê ficheiros: nunca escreve nada no aparelho.

const latin1 = new TextDecoder("latin1");

/** Descomprime (zlib) se o ficheiro vier comprimido; senão devolve-o igual. */
export async function inflar(u8) {
  if (u8[0] !== 0x78) return u8;
  try {
    const ds = new DecompressionStream("deflate");
    const buf = await new Response(new Blob([u8]).stream().pipeThrough(ds)).arrayBuffer();
    return new Uint8Array(buf);
  } catch {
    return u8;
  }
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
export async function lerSessao(u8) {
  const buf = await inflar(u8);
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
  return { voltas: classificar(lista), meta };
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
  for (const f of ficheiros) {
    progresso(++i, ficheiros.length, f.name);
    const nome = f.name.split(/[\\/]/).pop();
    // f.bytes: dados já lidos (Node/app nativa). Atenção: File.bytes também existe como método no browser.
    const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(await f.arrayBuffer());
    const m = nome.match(/^(a_\d+)\.(xrz|hrz|xri)$/i);
    if (m) {
      const ext = m[2].toLowerCase();
      if (ext === "xri") get(m[1]).xri = lerXri(bytes);
      else get(m[1]).sessao = await lerSessao(bytes);
    } else if (/summary\d*\.csv$/i.test(nome)) {
      resumo = { ...resumo, ...lerResumoCsv(latin1.decode(bytes)) };
    } else if (/_odo_\.bin$/i.test(nome)) {
      contadores = lerContadores(bytes);
    }
  }
  const ids = new Set([...Object.keys(porId), ...Object.keys(resumo)]);
  const sessoes = [...ids].sort().map((id) => montarSessao(id, { ...porId[id], resumo: resumo[id] }));
  return { sessoes, contadores };
}
