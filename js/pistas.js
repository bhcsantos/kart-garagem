// Lê um ficheiro de pistas (.ztracks: um ZIP com um .tkk por pista) exportado pelo utilizador. As pistas ficam só na
// conta dele. Funciona no browser e no Node 18+. De cada pista guarda-se o nome, a meta e o traçado.

export const RAIO_KM = 500;    // só se guardam as pistas a esta distância das sessões
const MAX_BYTES = 700_000;     // um documento do Firestore leva 1 MB

const utf8 = new TextDecoder("utf-8");
const texto = (u8) => { const z = u8.indexOf(0); return utf8.decode(z >= 0 ? u8.subarray(0, z) : u8).trim(); };

export function distKm(a, b) {
  const r = Math.PI / 180, h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Entradas de um ZIP, pelo diretório que está no fim do ficheiro. */
function entradasZip(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let f = u8.length - 22;
  while (f >= 0 && dv.getUint32(f, true) !== 0x06054b50) f--;
  if (f < 0) throw new Error("não é um ficheiro de pistas válido");
  const out = [];
  for (let i = dv.getUint32(f + 16, true), n = dv.getUint16(f + 10, true); n > 0 && dv.getUint32(i, true) === 0x02014b50; n--) {
    const local = dv.getUint32(i + 42, true), ini = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const nNome = dv.getUint16(i + 28, true);
    out.push({ nome: utf8.decode(u8.subarray(i + 46, i + 46 + nNome)), metodo: dv.getUint16(i + 10, true), dados: u8.subarray(ini, ini + dv.getUint32(i + 20, true)) });
    i += 46 + nNome + dv.getUint16(i + 30, true) + dv.getUint16(i + 32, true);
  }
  return out;
}

async function abrir(e) {
  if (e.metodo === 0) return e.dados;
  return new Uint8Array(await new Response(new Blob([e.dados]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
}

/** Um .tkk: blocos `<hTAG LEN F> payload <TAG SUM>`. */
function lerPista(u8, id) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), B = {};
  for (let i = 0; i + 12 <= u8.length && u8[i] === 0x3c && u8[i + 1] === 0x68;) {
    const len = dv.getUint32(i + 6, true), tag = texto(u8.subarray(i + 2, i + 6));
    if (i + 12 + len > u8.length) break;
    B[tag] ??= u8.subarray(i + 12, i + 12 + len);
    i += 20 + len;
  }
  if (!B.pts || !B.Ptkk || !B.Vnfo) return null;
  const p = new DataView(B.pts.buffer, B.pts.byteOffset, B.pts.byteLength), n = Math.floor(B.pts.length / 12);
  if (n < 20) return null;
  const lat = p.getInt32(0, true) / 1e7, lon = p.getInt32(4, true) / 1e7;
  if (!lat || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), xy = []; // decímetros a partir da meta
  for (let k = 0; k < n; k++) xy.push(Math.round((p.getInt32(k * 12 + 4, true) / 1e7 - lon) * kx * 10), Math.round((p.getInt32(k * 12, true) / 1e7 - lat) * 110574 * 10));
  if (xy.some((v) => Math.abs(v) > 60000)) return null;
  return { id, nome: texto(B.Ptkk.subarray(4)), variante: texto(B.Vnfo.subarray(0, 28)), lat, lon, xy: xy.join(",") };
}

/** Pistas a menos de RAIO_KM de algum dos sítios [{ lat, lon }], das mais próximas para as mais afastadas. */
export async function lerPistas(u8, sitios, progresso = () => {}) {
  const todas = entradasZip(u8).filter((e) => /\.tkk$/i.test(e.nome)), perto = [];
  for (let i = 0; i < todas.length; i += 50) {
    progresso(i, todas.length);
    for (const [k, b] of (await Promise.all(todas.slice(i, i + 50).map((e) => abrir(e).catch(() => null)))).entries()) {
      const p = b && lerPista(b, todas[i + k].nome.replace(/\.tkk$/i, ""));
      const km = p && Math.min(...sitios.map((s) => distKm(s, p)));
      if (p && km <= RAIO_KM) perto.push([km, p]);
    }
  }
  perto.sort((a, b) => a[0] - b[0]);
  const out = [];
  let bytes = 0;
  for (const [, p] of perto) { bytes += p.xy.length + p.nome.length * 2 + 150; if (bytes > MAX_BYTES) break; out.push(p); }
  return { pistas: out, noFicheiro: todas.length };
}
