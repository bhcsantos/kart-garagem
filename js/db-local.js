// Modo "experimentar sem conta": mesma interface do db.js, mas os dados
// ficam só neste browser (localStorage). Útil para testar e para demonstração.
export const COLECOES = ["karts", "sessoes", "contadores", "tarefas", "manutencoes", "despesas"];
const CHAVE = "kg-local";
const FLAG = "kg-local-ativo";
const UTIL = { uid: "local", displayName: "Sem conta (só neste aparelho)", email: "" };

export const auth = { currentUser: null };
let dados = carregar();
const ouvintes = new Set();
let aoUtil = null;

function carregar() {
  try { return JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { return {}; }
}
function persistir() {
  localStorage.setItem(CHAVE, JSON.stringify(dados));
  const estado = Object.fromEntries(COLECOES.map((c) => [c, Object.entries(dados[c] || {}).map(([id, d]) => ({ id, ...d }))]));
  for (const cb of ouvintes) setTimeout(() => cb(estado), 0);
}
const novoId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
const limpar = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export const ativo = () => localStorage.getItem(FLAG) === "1";
export function entrarLocal() {
  localStorage.setItem(FLAG, "1");
  auth.currentUser = UTIL;
  aoUtil?.(UTIL);
}
export const sair = async () => {
  localStorage.removeItem(FLAG);
  auth.currentUser = null;
  aoUtil?.(null);
};
export function aoMudarUtilizador(cb) {
  aoUtil = cb;
  auth.currentUser = ativo() ? UTIL : null;
  setTimeout(() => cb(auth.currentUser), 0);
}
const semConta = () => Promise.reject(new Error("Sem Firebase configurado: usa “Experimentar sem conta”."));
export const entrarGoogle = semConta, entrarEmail = semConta, criarConta = semConta, recuperar = semConta;

export function escutar(cb) {
  ouvintes.add(cb);
  persistir();
  return () => ouvintes.delete(cb);
}

function escrever(c, id, d, merge = true) {
  dados[c] ||= {};
  dados[c][id] = { ...(merge ? dados[c][id] : {}), ...limpar(d) };
}
export async function adicionar(c, d) { const id = novoId(); escrever(c, id, d, false); persistir(); return id; }
export async function gravar(c, id, d) { escrever(c, id, d); persistir(); }
export async function alterar(c, id, d) {
  if (!dados[c]?.[id]) throw new Error("Documento não existe");
  escrever(c, id, d); persistir();
}
export async function apagar(c, id) { delete dados[c]?.[id]; persistir(); }
export async function emLote(ops) {
  for (const [tipo, c, id, d] of ops) {
    if (tipo === "apagar") delete dados[c]?.[id];
    else escrever(c, id || novoId(), d);
  }
  persistir();
}
export async function apagarTudo() { dados = {}; persistir(); }
export async function guardarPerfil() {}
