// Tempo que fazia na pista à hora da sessão (Open-Meteo, gratuito e sem chave).
// Vai buscar uma vez por dia/pista e fica guardado na sessão: não volta a pedir.

const TEXTO = {
  0: ["☀️", "Céu limpo"], 1: ["🌤️", "Pouco nublado"], 2: ["⛅", "Parcialmente nublado"], 3: ["☁️", "Encoberto"],
  45: ["🌫️", "Nevoeiro"], 48: ["🌫️", "Nevoeiro"],
  51: ["🌦️", "Chuvisco fraco"], 53: ["🌦️", "Chuvisco"], 55: ["🌧️", "Chuvisco forte"], 56: ["🌧️", "Chuvisco gelado"], 57: ["🌧️", "Chuvisco gelado"],
  61: ["🌧️", "Chuva fraca"], 63: ["🌧️", "Chuva"], 65: ["🌧️", "Chuva forte"], 66: ["🌧️", "Chuva gelada"], 67: ["🌧️", "Chuva gelada"],
  71: ["🌨️", "Neve fraca"], 73: ["🌨️", "Neve"], 75: ["🌨️", "Neve forte"], 77: ["🌨️", "Neve"],
  80: ["🌦️", "Aguaceiros fracos"], 81: ["🌦️", "Aguaceiros"], 82: ["⛈️", "Aguaceiros fortes"],
  85: ["🌨️", "Aguaceiros de neve"], 86: ["🌨️", "Aguaceiros de neve"], 95: ["⛈️", "Trovoada"], 96: ["⛈️", "Trovoada"], 99: ["⛈️", "Trovoada"],
};
const noite = (m) => m?.dia === 0 && m.cod <= 2;
export const icone = (m) => (noite(m) ? (m.cod === 2 ? "☁️" : "🌙") : (TEXTO[m?.cod] || ["", ""])[0]);
export const descricao = (m) => (noite(m) ? (m.cod === 0 ? "Noite limpa" : "Noite, poucas nuvens") : (TEXTO[m?.cod] || ["", "—"])[1]);

/** Estado do piso estimado pela chuva das últimas horas. */
export function piso(m) {
  if (!m) return "";
  if (m.chuva3h >= 0.3) return "piso molhado";
  if (m.chuvaAntes >= 1) return "pode haver zonas húmidas";
  return "piso seco";
}

/** Hora (0–23) a meio da sessão. */
function horaDaSessao(s) {
  const [h, mi] = (s.hora || "").split(":").map(Number);
  if (!isFinite(h)) return 12;
  const min = h * 60 + (mi || 0) + (s.duracaoMs || 0) / 120000;
  return Math.max(0, Math.min(23, Math.round(min / 60)));
}

const tentados = new Set(); // só tenta uma vez por abertura da app

/**
 * Para as sessões sem tempo guardado, pede ao Open-Meteo (um pedido por dia e pista)
 * e grava em sessao.meteo. Devolve quantas ficaram com tempo.
 */
export async function completarMeteo(sessoes, gravar) {
  const hoje = new Date().toISOString().slice(0, 10);
  // coordenadas: da própria sessão ou de outra sessão da mesma pista
  const coords = {};
  for (const s of sessoes) if (s.latPista != null && s.pista && !coords[s.pista]) coords[s.pista] = [s.latPista, s.lonPista];
  const grupos = new Map();
  for (const s of sessoes) {
    if (s.meteo || !s.data || s.data >= hoje || tentados.has(s.id)) continue;
    const c = s.latPista != null ? [s.latPista, s.lonPista] : coords[s.pista];
    if (!c) continue;
    tentados.add(s.id);
    const k = `${s.data}|${c[0].toFixed(2)}|${c[1].toFixed(2)}`;
    (grupos.get(k) || grupos.set(k, { data: s.data, c, ss: [] }).get(k)).ss.push(s);
  }
  let n = 0;
  for (const { data, c, ss } of grupos.values()) {
    try {
      const dias = (Date.parse(hoje) - Date.parse(data)) / 864e5;
      // O arquivo histórico chega com uns dias de atraso; para dias recentes usa a previsão (que guarda o passado).
      const base = dias > 7 ? "https://archive-api.open-meteo.com/v1/archive" : "https://api.open-meteo.com/v1/forecast";
      const q = new URLSearchParams({
        latitude: c[0].toFixed(3), longitude: c[1].toFixed(3), start_date: data, end_date: data, timezone: "auto",
        hourly: "weather_code,temperature_2m,precipitation,cloud_cover,wind_speed_10m,relative_humidity_2m,is_day",
      });
      const r = await fetch(`${base}?${q}`);
      if (!r.ok) continue;
      const H = (await r.json()).hourly;
      if (!H?.time?.length) continue;
      for (const s of ss) {
        const i = horaDaSessao(s);
        if (H.weather_code[i] == null || H.temperature_2m[i] == null) continue;
        const soma = (a, b) => H.precipitation.slice(Math.max(0, a), b + 1).reduce((t, v) => t + (v || 0), 0);
        const meteo = {
          cod: H.weather_code[i], temp: Math.round(H.temperature_2m[i] * 10) / 10,
          chuva: H.precipitation[i] ?? 0, chuva3h: Math.round(soma(i - 2, i) * 10) / 10, chuvaAntes: Math.round(soma(0, i - 3) * 10) / 10,
          nuvens: H.cloud_cover[i], vento: Math.round(H.wind_speed_10m[i]), hum: H.relative_humidity_2m[i], hora: i, dia: H.is_day?.[i] ?? 1,
        };
        await gravar(s.id, { meteo });
        s.meteo = meteo;
        n++;
      }
    } catch { /* sem rede: tenta na próxima abertura */ }
  }
  return n;
}
