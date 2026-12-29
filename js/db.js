// Firebase: autenticação e Firestore. Os dados de cada piloto ficam em
// users/{uid}/... e funcionam offline (sobem quando houver rede).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, browserPopupRedirectResolver,
  onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithCredential, getRedirectResult,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification, signOut,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, writeBatch,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig, clienteGoogle } from "./config.js";
import * as nativo from "./nativo.js";

const app = initializeApp(firebaseConfig);
// Nos telemóveis, getAuth carrega a janela de entrada da Google antes de dizer quem está ligado, o que atrasa a abertura.
// Na app Android (que nem a usa) e a quem já tem a sessão iniciada, a janela só se carrega ao tocar em "Entrar com Google".
const ENTROU = "kg-entrou";
const entradaLeve = nativo.disponivel() || localStorage.getItem(ENTROU) === "1";
export const auth = entradaLeve ? initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] }) : getAuth(app);
auth.languageCode = "pt-PT"; // idioma dos emails do Firebase
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

export const COLECOES = ["karts", "sessoes", "contadores", "tarefas", "manutencoes", "despesas"];

// Entra-se por uma janela (popup). Ir à página da Google e voltar só serve de recurso onde não há janelas: os browsers
// atuais separam o armazenamento entre sites e, no regresso, o login perde-se sem erro. Janela bloqueada: avisa-se.
if (!entradaLeve) getRedirectResult(auth).catch((e) => console.warn("Entrada por redireção:", e.code));
// Na app Android a conta escolhe-se no ecrã do Android; é o mesmo utilizador (e os mesmos dados) do site.
const entrarNativo = async () => {
  const { token } = await nativo.pedir("entrar", { cliente: clienteGoogle }, "token");
  return signInWithCredential(auth, GoogleAuthProvider.credential(token));
};
export const entrarGoogle = () => nativo.disponivel() ? entrarNativo() : signInWithPopup(auth, new GoogleAuthProvider(), browserPopupRedirectResolver).catch((e) => {
  if (e.code === "auth/operation-not-supported-in-this-environment") {
    return signInWithRedirect(auth, new GoogleAuthProvider(), browserPopupRedirectResolver);
  }
  throw e;
});
export const entrarEmail = (e, p) => signInWithEmailAndPassword(auth, e, p);
/** Cria a conta e pede a confirmação do email; se o envio falhar, a conta fica na mesma e o aviso deixa reenviar. */
export const criarConta = async (e, p) => {
  const r = await createUserWithEmailAndPassword(auth, e, p);
  await confirmarEmail().catch((x) => console.warn("Email de confirmação:", x.code));
  return r;
};
/** Pede o email ao nosso serviço (servico-email/worker.js). Devolve false se ele falhar, para se usar o email simples do Firebase. */
async function pedirEmail(dados) {
  let r;
  try {
    r = await fetch("https://kart-email.bhcsantos.workers.dev/", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(dados), signal: AbortSignal.timeout(12000),
    });
  } catch { return false; }
  if (r.status === 429) throw Object.assign(new Error("Demasiados pedidos"), { code: "auth/too-many-requests" });
  if (r.status === 400) throw Object.assign(new Error("Email inválido"), { code: "auth/invalid-email" });
  return r.ok;
}
export const confirmarEmail = async () => {
  const u = auth.currentUser;
  if (!await pedirEmail({ tipo: "confirmar", idToken: await u.getIdToken() })) await sendEmailVerification(u);
};
/** Contas com palavra-passe ainda por confirmar. Pergunta ao servidor, porque a confirmação faz-se noutra página. */
export const faltaConfirmar = async () => {
  const u = auth.currentUser;
  if (!u?.email || u.emailVerified || !u.providerData.some((x) => x.providerId === "password")) return false;
  await u.reload().catch(() => {});
  return !auth.currentUser?.emailVerified;
};
export const recuperar = async (e) => {
  if (!await pedirEmail({ tipo: "palavra-passe", email: e })) await sendPasswordResetEmail(auth, e);
};
export const sair = () => signOut(auth);
export const aoMudarUtilizador = (cb) => onAuthStateChanged(auth, (u) => {
  if (u) localStorage.setItem(ENTROU, "1"); else localStorage.removeItem(ENTROU);
  return cb(u);
});

const uid = () => auth.currentUser.uid;
const col = (nome) => collection(db, "users", uid(), nome);
const limpar = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

/** Escuta todas as coleções do utilizador; chama cb(estado) a cada alteração. */
export function escutar(cb) {
  const estado = Object.fromEntries(COLECOES.map((c) => [c, []]));
  const pendentes = new Set(COLECOES);
  const parar = COLECOES.map((c) => onSnapshot(col(c), (snap) => {
    estado[c] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    pendentes.delete(c);
    if (!pendentes.size) cb(estado);
  }, (e) => console.error(c, e)));
  return () => parar.forEach((f) => f());
}

export const adicionar = (c, dados) => addDoc(col(c), limpar(dados)).then((r) => r.id);
export const gravar = (c, id, dados) => setDoc(doc(col(c), id), limpar(dados), { merge: true });
export const alterar = (c, id, dados) => updateDoc(doc(col(c), id), limpar(dados));
export const apagar = (c, id) => deleteDoc(doc(col(c), id));
/** Lê um documento (para dados grandes que não se escutam, como a telemetria). */
export const ler = async (c, id) => { const d = await getDoc(doc(col(c), id)); return d.exists() ? { id: d.id, ...d.data() } : null; };

/** Várias escritas em lotes de 400 (o limite do Firestore é 500). */
export async function emLote(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    for (const [tipo, c, id, dados] of ops.slice(i, i + 400)) {
      const ref = id ? doc(col(c), id) : doc(col(c));
      if (tipo === "apagar") b.delete(ref);
      else b.set(ref, limpar(dados), { merge: true });
    }
    await b.commit();
  }
}

/** Apaga todos os dados do utilizador (não apaga a conta de login). */
export async function apagarTudo() {
  const ops = [];
  for (const c of [...COLECOES, "telemetria"]) for (const d of (await getDocs(col(c))).docs) ops.push(["apagar", c, d.id]);
  await emLote(ops);
  await deleteDoc(doc(db, "users", uid())).catch(() => {});
}

// Setores das pistas: comuns a todas as contas (só leitura). Só a conta que gere o site os escreve: ver firestore.rules.
const GERE_SETORES = "xUsPLDRiqgfHTtC70swDw34ezOw2";
export const gereSetores = () => auth.currentUser?.uid === GERE_SETORES;
export const lerSetores = async (q) => { const d = await getDoc(doc(db, "setores", q)); return d.exists() ? d.data().pistas : []; };
/** quadros: [[quadrado, pistas], ...] */
export async function guardarSetores(quadros, progresso = () => {}) {
  for (let i = 0; i < quadros.length; i += 200) {
    progresso(i, quadros.length);
    const b = writeBatch(db);
    for (const [q, pistas] of quadros.slice(i, i + 200)) b.set(doc(db, "setores", q), { pistas });
    await b.commit();
  }
}
export async function guardarPerfil(dados) {
  await setDoc(doc(db, "users", uid()), limpar(dados), { merge: true });
}
