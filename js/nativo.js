// Ponte com a app Android: descarrega do registador por WiFi e entra com a conta Google.
// No browser normal window.KartNativo não existe e nada disto aparece.

export const disponivel = () => Boolean(window.KartNativo);

const ouvintes = new Set();
if (disponivel()) window.KartNativo.onmessage = (ev) => { const m = JSON.parse(ev.data); [...ouvintes].forEach((f) => f(m)); };

export const enviar = (cmd, dados = {}) => window.KartNativo.postMessage(JSON.stringify({ cmd, ...dados }));

/** Envia um pedido e espera pela resposta do tipo indicado (ou por um erro). */
export function pedir(cmd, dados, tipo, aoEstado = () => {}) {
  return new Promise((ok, falha) => {
    const f = (m) => {
      if (m.tipo === "estado") return aoEstado(m);
      if (m.tipo !== tipo && m.tipo !== "erro") return;
      ouvintes.delete(f);
      if (m.tipo === "erro") falha(new Error(m.texto)); else ok(m);
    };
    ouvintes.add(f);
    enviar(cmd, dados);
  });
}

export const guardados = async () => (await pedir("guardados", {}, "guardados")).ficheiros;

/** Lê um ficheiro já guardado no telemóvel, no formato que o importador espera. */
export async function lerFicheiro(nome) {
  const { b64 } = await pedir("ler", { nome }, "ficheiro");
  return { name: nome, bytes: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) };
}

/** Depois de largar o WiFi do registador, a internet pode demorar uns segundos a voltar. */
export async function haInternet(tentativas = 8) {
  for (let i = 0; i < tentativas; i++) {
    try {
      await fetch("https://firestore.googleapis.com/", { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(4000) });
      return true;
    } catch { await new Promise((r) => setTimeout(r, 1500)); }
  }
  return false;
}
