// Versões da app Android: o APK é publicado nas versões do GitHub (etiqueta app-vN, N = versionCode).
const REPO = "bhcsantos/kart-garagem";
export const APK = `https://github.com/${REPO}/releases/latest/download/Kart-EncheMais.apk`;

/** Versão da app onde o site está aberto. As primeiras não a diziam: contam como 0. */
export const versaoInstalada = () => Number(navigator.userAgent.match(/KartGarage\/(\d+)/)?.[1] ?? 0);

let ultima = null, vistaEm = 0;
/** Última versão publicada, ou null sem rede ou sem versões. Pergunta no máximo uma vez por hora. */
export async function ultimaVersao() {
  if (ultima && Date.now() - vistaEm < 3600e3) return ultima;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return ultima;
    const d = await r.json(), numero = Number(d.tag_name?.match(/^app-v(\d+)$/)?.[1]);
    if (!numero) return ultima;
    vistaEm = Date.now();
    ultima = { numero, nome: `1.${numero}`, notas: (d.body || "").trim(), data: d.published_at, bytes: d.assets?.[0]?.size };
  } catch {}
  return ultima;
}
