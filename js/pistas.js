// Analisa um ficheiro de pistas (.ztracks: um ZIP com um .tkk por pista) e fica só com o resultado: onde está a meta,
// o comprimento e o fim de cada setor. Nem nomes nem traçados saem daqui. Funciona no browser e no Node 18+.
import { analisarTracado } from "./setores.js";

const BEIRA = 0.05; // graus: uma pista junto ao limite do quadrado fica também no do lado

/** Quadrado de 1 grau onde se guardam (e procuram) os setores de um sítio. */
export const quadrado = (lat, lon) => `${Math.floor(lat)}_${Math.floor(lon)}`;

const utf8 = new TextDecoder("utf-8");
const texto = (u8) => { const z = u8.indexOf(0); return utf8.decode(z >= 0 ? u8.subarray(0, z) : u8).trim(); };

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

/** Setores de um .tkk. Blocos `<hTAG LEN F> payload <TAG SUM>`. */
function lerPista(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), B = {};
  for (let i = 0; i + 12 <= u8.length && u8[i] === 0x3c && u8[i + 1] === 0x68;) {
    const len = dv.getUint32(i + 6, true), tag = texto(u8.subarray(i + 2, i + 6));
    if (i + 12 + len > u8.length) break;
    B[tag] ??= u8.subarray(i + 12, i + 12 + len);
    i += 20 + len;
  }
  if (!B.pts) return null;
  const p = new DataView(B.pts.buffer, B.pts.byteOffset, B.pts.byteLength), n = Math.floor(B.pts.length / 12);
  if (n < 20) return null;
  const lat = p.getInt32(0, true) / 1e7, lon = p.getInt32(4, true) / 1e7;
  if (!lat || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), xy = []; // metros a partir da meta
  for (let k = 0; k < n; k++) xy.push([(p.getInt32(k * 12 + 4, true) / 1e7 - lon) * kx, (p.getInt32(k * 12, true) / 1e7 - lat) * 110574]);
  if (xy.some((q) => Math.abs(q[0]) > 20000 || Math.abs(q[1]) > 20000)) return null;
  const a = analisarTracado(xy);
  return a.s || a.r ? { lat, lon, ...a } : null;
}

/** Analisa todas as pistas do ficheiro: { quadros: Map(quadrado -> pistas), pistas, noFicheiro }. */
export async function analisarPistas(u8, progresso = () => {}) {
  const todas = entradasZip(u8).filter((e) => /\.tkk$/i.test(e.nome)), quadros = new Map();
  let pistas = 0;
  for (let i = 0; i < todas.length; i += 50) {
    progresso(i, todas.length);
    for (const b of await Promise.all(todas.slice(i, i + 50).map((e) => abrir(e).catch(() => null)))) {
      let p = null;
      try { p = b && lerPista(b); } catch (e) { console.warn("pista ignorada", e); }
      if (!p) continue;
      pistas++;
      const onde = new Set([-BEIRA, BEIRA].flatMap((a) => [-BEIRA, BEIRA].map((o) => quadrado(p.lat + a, p.lon + o))));
      for (const q of onde) quadros.set(q, [...(quadros.get(q) || []), p]);
    }
    await new Promise((r) => setTimeout(r)); // deixa o ecrã atualizar
  }
  return { quadros, pistas, noFicheiro: todas.length };
}
