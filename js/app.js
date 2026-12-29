import { configurado } from "./config.js";
import { importarFicheiros, deB64, limparVel } from "./xrk.js";
import * as meteo from "./meteo.js";
import * as nativo from "./nativo.js";
import * as partilha from "./partilha.js";
import { calcularSetores } from "./setores.js";
import { analisarPistas, quadrado } from "./pistas.js";
import { APK, versaoInstalada, ultimaVersao } from "./versao.js";
import {
  CONTADOR_BASE, TAREFAS_EXEMPLO, PLANOS, VERIFICACOES_SESSAO, ultimasLeituras, leituraBase, tarefasComEstado, resumoCustos,
} from "./manutencao.js";

let aBuscarMeteo = false, vistosGuardados = false;
const VERSAO_PARTILHA = 18; // primeira versão da app Android que sabe partilhar e guardar imagens
const MIN_VOLTAS = 3; // sessões com menos voltas são descartadas na importação
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const tVolta = (ms) => {
  if (ms == null) return "—";
  const m = Math.floor(ms / 60000), s = (ms % 60000) / 1000;
  return m ? `${m}:${s.toFixed(3).padStart(6, "0")}` : s.toFixed(3);
};
const hm = (seg) => `${Math.floor(seg / 3600)}h${String(Math.floor((seg % 3600) / 60)).padStart(2, "0")}`;
const km = (m) => (m / 1000).toLocaleString("pt-PT", { maximumFractionDigits: 1 });
const eur = (v) => (v == null ? "—" : Number(v).toLocaleString("pt-PT", { style: "currency", currency: "EUR" }));
const dPT = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join("/") : "—");
const hoje = () => new Date().toISOString().slice(0, 10);
const agora = () => new Date().toISOString().slice(0, 19);
const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
const corPct = (p) => (p >= 100 ? "var(--bad)" : p >= 85 ? "var(--warn)" : "var(--ok)");
const ESTADO = { ok: "OK", aviso: "Em breve", vencida: "Vencida" };
const n1 = (v) => Number(v).toLocaleString("pt-PT", { maximumFractionDigits: 1 });
const faltaTxt = (r) => (!r ? "—" : r.valor < 0 ? `atrasada ${n1(Math.abs(r.valor))} ${r.unidade}` : `faltam ${n1(r.valor)} ${r.unidade}`);
const CATEGORIAS = ["Pneus", "Combustível/óleo", "Peças", "Motor (oficina)", "Pista/treinos", "Inscrições", "Transporte", "Outros"];
const guardado = (k, def) => { try { return localStorage.getItem(k) ?? def; } catch { return def; } };
const guardar = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

let db = null;           // módulo db.js (carregado só se o Firebase estiver configurado)
let E = null;            // estado: { karts, sessoes, contadores, tarefas, manutencoes, despesas }
let kartId = guardado("kart", "");
let separador = guardado("tab", "painel");
let sessaoSel = null;
const setoresZona = new Map(); // setores já analisados, por quadrado de 1 grau (promessas: lê-se só quando é preciso)

/** Só chegou o resumo do registador: o ficheiro com as voltas ainda não foi lido. */
const soResumo = (s) => !s.temDados && !(s.voltas || []).length && (s.nVoltas || 0) >= MIN_VOLTAS;

/** Falhas de descargas anteriores: pedem-se sempre outra vez. Um ficheiro cortado só fica dado como final quando
 *  vem duas vezes com o mesmo tamanho (na primeira, o registador podia ainda estar a gravá-lo). */
const porCompletar = (s) => soResumo(s) || Boolean(s.cortado && !s.cortadoFinal);

/* ---------------------------------------------------------------- arranque */
// Sem Firebase configurado, ou se o utilizador escolheu "Experimentar sem conta",
// os dados ficam só neste browser (db-local.js).
const local = await import("./db-local.js");
db = !configurado() || local.ativo() ? local : await import("./db.js");
let pararEscuta = null;
db.aoMudarUtilizador(async (u) => {
  pararEscuta?.();
  E = null; setoresZona.clear();
  $("#login").hidden = !!u;
  $("#app").hidden = !u;
  $("#aCarregar").hidden = !u; // com conta, fica até chegarem os dados
  if (!u) {
    if (db === local && configurado()) location.reload(); // saiu do modo local: volta ao Firebase
    return;
  }
  const nomeConta = db === local ? "Sem conta (local)" : u.displayName || u.email || "Conta";
  $("#contaBtn").textContent = db === local ? "?" : nomeConta.trim()[0].toUpperCase();
  $("#contaBtn").title = nomeConta;
  db.guardarPerfil({ nome: u.displayName || null, email: u.email || null, ultimoAcesso: agora() }).catch(() => {});
  avisarEmail();
  pararEscuta = db.escutar((estado) => {
    E = estado; aplicarRemocoes(E.sessoes); resolverPistas(E.sessoes); desenhar();
    if (nativo.disponivel() && !vistosGuardados) { vistosGuardados = true; retomarEnvio(); }
    // Tempo na pista: só para sessões que ainda não o têm guardado.
    if (!aBuscarMeteo && E.sessoes.some((x) => !x.meteo)) {
      aBuscarMeteo = true;
      meteo.completarMeteo(E.sessoes, (id, d) => db.gravar("sessoes", id, d)).finally(() => (aBuscarMeteo = false));
    }
  });
});
ligarLogin();
avisarVersao();
document.addEventListener("visibilitychange", () => { if (!document.hidden) { avisarVersao(); avisarEmail(); retomarEnvio(); } });
addEventListener("online", () => retomarEnvio());

/** Envia o que ficou no telemóvel por falta de internet (por exemplo, enquanto estava no WiFi do registador). */
async function retomarEnvio() {
  if (!nativo.disponivel() || !E || !vistosGuardados) return;
  try { const r = await enviarGuardados(); if (r?.novas.length) resumoDescarga(r); } catch (e) { console.error(e); }
}

/** Na app Android, avisa quando há um APK mais recente do que o instalado. "Agora não" cala só essa versão. */
async function avisarVersao() {
  if (!nativo.disponivel()) return sugerirApp();
  const v = await ultimaVersao(), el = $("#avisoApp");
  if (!v || v.numero <= versaoInstalada() || Number(guardado("versaoIgnorada", 0)) >= v.numero) { el.hidden = true; return; }
  el.innerHTML = `<div><strong>Há uma versão nova da app</strong><div class="muted">${v.notas ? esc(v.notas) : `Versão ${esc(v.nome)}.`} Instala por cima da atual: não perdes nada.</div></div>
    <div class="row"><button class="ghost" id="versaoDepois">Agora não</button><a class="btn primary" href="${APK}">Descarregar</a></div>`;
  el.hidden = false;
  $("#versaoDepois").onclick = () => { guardar("versaoIgnorada", v.numero); el.hidden = true; };
}

/** Conta com palavra-passe por confirmar: avisa, sem bloquear nada, e deixa reenviar o email. */
async function avisarEmail() {
  const el = $("#avisoEmail"), falta = db.auth.currentUser && await db.faltaConfirmar();
  if (!falta) { el.hidden = true; return; }
  if (!el.hidden) return; // já está à vista: não apagar a resposta do reenvio
  el.innerHTML = `<div><strong>Confirma o teu email</strong><div class="muted" id="emailTxt">Abre o link que enviámos para ${esc(db.auth.currentUser.email)}. Se não o encontras, vê no spam ou pede outro.</div></div>
    <button class="ghost" id="emailReenviar">Enviar outra vez</button>`;
  el.hidden = false;
  $("#emailReenviar").onclick = async (ev) => {
    ev.target.disabled = true;
    try { await db.confirmarEmail(); $("#emailTxt").textContent = "Enviado. Abre o link que está no email e volta aqui."; }
    catch (e) { $("#emailTxt").textContent = traduzErro(e); ev.target.disabled = false; }
  };
}

/** No browser de um Android, sugere a app APK. "Agora não" cala de vez; continua em Conta. */
function sugerirApp() {
  const el = $("#avisoApp");
  if (!/Android/i.test(navigator.userAgent) || guardado("appSugerida", "0") === "1") return;
  el.innerHTML = `<div><strong>Usa a app Android</strong><div class="muted">Descarrega as sessões diretamente do registador, por WiFi, para esta mesma conta. Se já a tens instalada, abre-a no telemóvel.</div></div>
    <div class="row"><button class="ghost" id="appDepois">Agora não</button><a class="btn primary" href="app.html">Instalar a app</a></div>`;
  el.hidden = false;
  $("#appDepois").onclick = () => { guardar("appSugerida", "1"); el.hidden = true; };
}

function ligarLogin() {
  const f = $("#loginForm"), msg = $("#loginMsg");
  $("#semConta").onclick = () => {
    if (db !== local) { local.entrarLocal(); location.reload(); } else local.entrarLocal();
  };
  if (!configurado()) {
    $("#entrarGoogle").hidden = f.hidden = $("#ouSep").hidden = true;
    msg.textContent = "O login ainda não está configurado neste site.";
    return;
  }
  const dizer = (t, bom) => { msg.textContent = t; msg.classList.toggle("bom", !!bom); };
  const erro = (e) => dizer(traduzErro(e));
  $("#entrarGoogle").onclick = () => { msg.textContent = ""; db.entrarGoogle().catch(erro); };
  f.onsubmit = (ev) => {
    ev.preventDefault();
    const { email, senha } = Object.fromEntries(new FormData(f));
    const acao = ev.submitter?.value === "criar" ? db.criarConta : db.entrarEmail;
    acao(email, senha).catch(erro);
  };
  $("#recuperar").onclick = () => {
    const email = f.email.value;
    if (!email) return dizer("Escreve o teu email primeiro.");
    db.recuperar(email).then(() => dizer("Se houver uma conta com esse email, vais receber um link para mudar a palavra-passe. Vê também o spam.", true)).catch(erro);
  };
}

function traduzErro(e) {
  const c = e?.code || "";
  if (c.includes("invalid-credential") || c.includes("wrong-password") || c.includes("user-not-found")) return "Email ou palavra-passe errados.";
  if (c.includes("email-already-in-use")) return "Já existe uma conta com este email.";
  if (c.includes("weak-password")) return "A palavra-passe tem de ter pelo menos 6 caracteres.";
  if (c.includes("popup-blocked")) return "O browser bloqueou a janela da Google. Permite janelas (pop-ups) para este site e tenta outra vez.";
  if (c.includes("popup-closed")) return "A janela da Google fechou-se antes de acabares de entrar. Tenta outra vez.";
  if (c.includes("cancelled-popup")) return "";
  if (c.includes("too-many-requests")) return "Demasiados pedidos seguidos. Espera uns minutos e tenta outra vez.";
  if (c.includes("invalid-email")) return "Esse email não parece válido.";
  if (c.includes("network-request-failed")) return "Sem ligação à Google. Vê a internet, ou se há um bloqueador de anúncios ativo, e tenta outra vez.";
  return e?.message || String(e);
}

/* ---------------------------------------------------------------- navegação */
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => mostrar(b.dataset.tab)));
$("#contaBtn").onclick = () => mostrar("conta");
function mostrar(tab) {
  separador = tab;
  guardar("tab", tab);
  desenhar();
}

const vistas = {};
let ultimoSeparador = null;
function desenhar() {
  if (!E) return;
  $("#aCarregar").hidden = true;
  if (!E.karts.find((k) => k.id === kartId)) kartId = E.karts[0]?.id || "";
  guardar("kart", kartId);
  arrancarTarefas();
  desenharKarts();
  if (!vistas[separador]) separador = "painel";
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === separador));
  $("#contaBtn").classList.toggle("active", separador === "conta");
  if (separador !== ultimoSeparador) window.scrollTo(0, 0); // ao redesenhar o mesmo separador, mantém a posição
  ultimoSeparador = separador;
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("active", s.id === separador));
  const el = $("#" + separador);
  try { vistas[separador](el); } catch (e) { console.error(e); el.innerHTML = `<div class="card empty">Erro: ${esc(e.message)}</div>`; }
}

/** Tarefas criadas antes de haver leitura do contador arrancam na leitura atual. */
const aArrancar = new Set();
function arrancarTarefas() {
  const base = kartId && leituraBase(E.contadores, kartId);
  if (!base) return;
  const ops = doKart(E.tarefas).filter((t) => t.ultSegundos == null && !aArrancar.has(t.id))
    .map((t) => (aArrancar.add(t.id), ["gravar", "tarefas", t.id, { ultSegundos: base.segundos, ultMetros: base.metros }]));
  if (ops.length) db.emLote(ops).catch((e) => console.error("arrancar tarefas", e));
}

/* ---------------------------------------------------------------- karts */
function desenharKarts() {
  const sel = $("#kartSel");
  sel.innerHTML = E.karts.map((k) => `<option value="${k.id}" ${k.id === kartId ? "selected" : ""}>${esc(k.nome)}</option>`).join("")
    + `<option value="__novo">＋ Novo kart…</option>`;
  sel.onchange = () => {
    if (sel.value === "__novo") { sel.value = kartId; return dialogoKart(); }
    kartId = sel.value;
    sessaoSel = null;
    desenhar();
  };
}

function dialogoKart(k = {}, depois) {
  dialogo(k.id ? "Editar kart" : "Novo kart", `
    <label>Nome</label><input name="nome" required value="${esc(k.nome || "")}" placeholder="ex.: Kart 346">
    <div class="f2"><div><label>Chassis</label><input name="chassis" value="${esc(k.chassis || "")}"></div>
    <div><label>Motor</label><input name="motor" value="${esc(k.motor || "")}"></div></div>
    <label>Notas</label><textarea name="notas" rows="2">${esc(k.notas || "")}</textarea>
    ${k.id ? "" : `<label>Plano de manutenção</label><select name="plano">
      ${Object.entries(PLANOS).map(([c, p]) => `<option value="${c}">${esc(p.nome)}</option>`).join("")}
      <option value="exemplo">Genérico (intervalos de exemplo)</option><option value="">Nenhum (crio as minhas tarefas)</option></select>`}`,
  async (v) => {
    const dados = { nome: v.nome.trim(), chassis: v.chassis || null, motor: v.motor || null, notas: v.notas || null };
    if (k.id) return db.alterar("karts", k.id, dados);
    const id = await db.adicionar("karts", { ...dados, plano: PLANOS[v.plano] ? v.plano : null, criadoEm: agora() });
    kartId = id;
    const lista = PLANOS[v.plano]?.tarefas
      || (v.plano === "exemplo" ? TAREFAS_EXEMPLO.map((t) => ({ ...t, notas: "Intervalo de exemplo: ajusta ao teu motor/fabricante." })) : []);
    await db.emLote(lista.map((t) => ["gravar", "tarefas", null, novaTarefaPlano(t, id, null)]));
    depois?.(id);
  });
}

function novaTarefaPlano(t, kart, base) {
  return { avisoPct: 85, ...t, kartId: kart, ultSegundos: base?.segundos ?? null, ultMetros: base?.metros ?? null, ultData: hoje(), ativa: true };
}

/** Aplica um plano ao kart atual: desativa as tarefas de exemplo e junta as do plano que faltam. */
async function aplicarPlano(codigo) {
  const plano = PLANOS[codigo];
  const ativas = doKart(E.tarefas).filter((t) => t.ativa !== false);
  const exemplo = ativas.filter((t) => (t.notas || "").startsWith("Intervalo de exemplo"));
  const ficam = new Set(ativas.filter((t) => !exemplo.includes(t)).map((t) => t.nome.toLowerCase()));
  const novas = plano.tarefas.filter((t) => !ficam.has(t.nome.toLowerCase()));
  if (!confirm(`Aplicar o plano ${plano.nome}?\n\n• ${exemplo.length} tarefas de exemplo ficam desativadas (o histórico mantém-se)\n• ${novas.length} tarefas do plano são criadas, a contar a partir de agora`)) return;
  const base = leituraBase(E.contadores, kartId);
  await db.emLote([
    ...exemplo.map((t) => ["gravar", "tarefas", t.id, { ativa: false }]),
    ...novas.map((t) => ["gravar", "tarefas", null, novaTarefaPlano(t, kartId, base)]),
    ["gravar", "karts", kartId, { plano: codigo }],
  ]);
}

/* ---------------------------------------------------------------- diálogo */
function dialogo(titulo, campos, aoGuardar) {
  const dlg = $("#dlg"), f = $("#dlgForm");
  f.innerHTML = `<h2>${esc(titulo)}</h2>${campos}
    <div class="actions"><button value="cancel" class="ghost" formnovalidate>Cancelar</button><button value="ok" class="primary">Guardar</button></div>`;
  f.onsubmit = async (ev) => {
    if (ev.submitter?.value !== "ok") return;
    ev.preventDefault();
    const dados = Object.fromEntries(new FormData(f).entries());
    try { await aoGuardar(dados); dlg.close(); desenhar(); } catch (e) { alert(e.message); }
  };
  dlg.showModal();
}

function semKart(el) {
  el.innerHTML = `<div class="card empty"><h2>Bem-vindo ao Kart EncheMais</h2>
    <p>Começa por criar o teu kart. Depois importa os ficheiros do registador de dados (sessões e contadores).</p>
    <button class="primary cta" id="primeiroKart">Criar kart</button></div>`;
  $("#primeiroKart").onclick = () => dialogoKart();
}

const doKart = (lista) => lista.filter((x) => x.kartId === kartId);

/* Pistas: quando o registador não reconhece a pista grava "AUTO_TRACK". Junta essas sessões
   à pista com nome mais próxima pelas coordenadas GPS (até 3 km); sem coordenadas, e se só
   houver uma pista com nome, usa essa. Só muda o que se mostra, não os dados guardados. */
const PISTA_AUTO = /^(auto[\s_-]*track)?$/i;
const RAIO_PISTA_KM = 3;
function distKm(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
/** Voltas removidas pelo utilizador ficam com tipo "removida" e saem das contas (melhor, média, rankings). */
function aplicarRemocoes(sessoes) {
  for (const s of sessoes) {
    // Valores ignorados pelo utilizador (ex.: velocidade máxima com um pico de GPS).
    if (s.ignorar?.includes("velMax")) { s.velMaxOriginal = s.velMax; s.velMax = null; }
    if (s.ignorar?.includes("melhor") && !(s.voltas || []).length) { s.melhorOriginal = s.melhorMs; s.melhorMs = null; s.melhorVolta = null; s.mediaMs = null; }
    tirarPicosVel(s);
    if (!s.voltasRemovidas?.length || !s.voltas) continue;
    const fora = new Set(s.voltasRemovidas);
    s.voltas = s.voltas.map((v) => (fora.has(v.n) ? { ...v, tipo: "removida", tipoOriginal: v.tipo } : v));
    const comp = s.voltas.filter((v) => v.tipo === "completa");
    const m = comp.reduce((a, v) => (!a || v.ms < a.ms ? v : a), null);
    s.melhorMs = m ? m.ms : null; s.melhorVolta = m ? m.n : null;
    s.mediaMs = comp.length ? Math.round(comp.reduce((a, v) => a + v.ms, 0) / comp.length) : null;
  }
}

/** Picos do GPS ao arrancar: uma 1.ª volta muito acima de todas as outras, ou uma máxima da sessão que nenhuma volta confirma. */
function tirarPicosVel(s) {
  const vs = s.voltas || [], resto = Math.max(0, ...vs.slice(1).map((v) => v.vmax || 0));
  if (!resto) return;
  if (vs[0].vmax > resto + 10) s.voltas = [{ ...vs[0], vmax: null, vmaxPico: true }, ...vs.slice(1)]; // o valor certo vem da telemetria
  const real = Math.max(resto, s.voltas[0].vmax || 0);
  if (s.velMax > real + 5) s.velMax = real;
}

function resolverPistas(sessoes) {
  for (const s of sessoes) if (s.pistaRegistador === undefined) s.pistaRegistador = s.pista || "";
  const comNome = sessoes.filter((s) => !PISTA_AUTO.test(s.pistaRegistador.trim()));
  const nomes = [...new Set(comNome.map((s) => s.pistaRegistador))];
  const refs = comNome.filter((s) => s.latPista != null).map((s) => ({ nome: s.pistaRegistador, lat: s.latPista, lon: s.lonPista }));
  for (const s of sessoes) {
    s.pista = s.pistaRegistador; s.pistaAuto = false;
    if (!PISTA_AUTO.test(s.pistaRegistador.trim())) continue;
    let nome = null, por = "gps";
    if (s.latPista != null && refs.length) {
      const aqui = { lat: s.latPista, lon: s.lonPista };
      const perto = refs.map((r) => [distKm(aqui, r), r.nome]).sort((a, b) => a[0] - b[0])[0];
      if (perto[0] <= RAIO_PISTA_KM) nome = perto[1];
    } else if (nomes.length === 1) { nome = nomes[0]; por = "unica"; }
    if (nome) { s.pista = nome; s.pistaAuto = por; }
  }
}
const diaSemana = (d) => {
  const t = new Date(String(d) + "T12:00:00");
  return isNaN(t) ? "" : ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"][t.getDay()];
};
const ordenarSessoes = (l) => [...l].sort((a, b) => (b.data + b.hora).localeCompare(a.data + a.hora));

/* ---------------------------------------------------------------- painel */
vistas.painel = (el) => {
  if (!kartId) return semKart(el);
  const leit = ultimasLeituras(E.contadores, kartId);
  const sys = leit[CONTADOR_BASE], usr = leit["Usr 1"];
  const sessoes = ordenarSessoes(doKart(E.sessoes));
  const tarefas = tarefasComEstado(E.tarefas, E.contadores, kartId);
  const alertas = tarefas.filter((t) => t.estado !== "ok");
  const custos = resumoCustos(doKart(E.manutencoes), E.despesas.filter((d) => !d.kartId || d.kartId === kartId), sessoes);
  const melhores = {};
  const med = medianaPorPista(sessoes.filter((s) => s.melhorMs > 30000).map((s) => [s.pista, s.melhorMs]));
  for (const s of sessoes) if (s.melhorMs > 30000 && s.melhorMs >= med[s.pista] * 0.8 && (!melhores[s.pista] || s.melhorMs < melhores[s.pista].melhorMs)) melhores[s.pista] = s;
  const reg = E.karts.find((k) => k.id === kartId)?.registador;
  el.innerHTML = `
  ${nativo.disponivel() || reg ? `<div class="card reg"><div><h3>Registador</h3>
      <div class="muted">${reg ? `Última descarga ${new Date(reg.em + "Z").toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}${reg.serie ? ` · n.º ${esc(reg.serie)}` : ""}` : "Ainda não descarregaste por WiFi."}</div></div>
      ${nativo.disponivel() ? '<button class="primary cta" id="descarregarReg">Descarregar</button>' : ""}</div>` : ""}
  <div class="grid kpis">
    <div class="card kpi"><h3>Motor (total)</h3><div class="v">${sys ? hm(sys.segundos) : "—"}</div>
      <div class="s">${sys ? km(sys.metros) + " km · lido " + dPT(sys.em) : "sem leitura: importa ou insere à mão"}</div></div>
    <div class="card kpi"><h3>Contador parcial</h3><div class="v">${usr ? hm(usr.segundos) : "—"}</div>
      <div class="s">${usr ? km(usr.metros) + " km (Usr 1)" : ""}</div></div>
    <div class="card kpi"><h3>Sessões</h3><div class="v">${sessoes.length}</div>
      <div class="s">${sessoes[0] ? "última " + dPT(sessoes[0].data) : ""}</div></div>
    <div class="card kpi"><h3>Custos</h3><div class="v">${eur(custos.total)}</div>
      <div class="s">${custos.porHora ? eur(custos.porHora) + " por hora de pista" : "regista custos no separador Custos"}</div></div>
  </div>
  <div class="grid">
    <div class="card"><h3>Alertas de manutenção</h3>${alertas.length ? alertas.map((t) => `
      <div class="alert ${t.estado}"><span class="pill ${t.estado}">${ESTADO[t.estado]}</span>
        <div class="txt"><strong>${esc(t.nome)}</strong> <span class="muted">${esc(t.componente || "")}</span><br>
        <span class="muted">${faltaTxt(t.falta)} · ${Math.round(t.pct)} % do intervalo</span></div>
        <button class="ghost" data-feito="${t.id}">Feito</button></div>`).join("")
      : `<div class="muted">Tudo em dia.${tarefas[0] ? " Próxima: " + esc(tarefas[0].nome) + " (" + faltaTxt(tarefas[0].falta) + ")" : ""}</div>`}
    </div>
    <div class="card"><h3>Melhores voltas por pista</h3><table>
      ${Object.values(melhores).map((s) => `<tr class="click" data-sid="${s.id}"><td>${esc(s.pista)}</td><td class="n"><strong>${tVolta(s.melhorMs)}</strong></td><td class="n muted">${dPT(s.data)}</td></tr>`).join("") || '<tr><td class="muted">—</td></tr>'}
    </table></div>
  </div>
  <div class="card"><h3>Últimas sessões</h3>${tabelaSessoes(sessoes.slice(0, 8))}</div>`;
  if ($("#descarregarReg")) $("#descarregarReg").onclick = dialogoRegistador;
  el.querySelectorAll("[data-feito]").forEach((b) => (b.onclick = () => dialogoFeito(tarefas.find((t) => t.id === b.dataset.feito))));
  el.querySelectorAll("[data-sid]").forEach((r) => (r.onclick = () => { sessaoSel = r.dataset.sid; mostrar("sessoes"); }));
  ligarDias(el);
};

// Dias abertos na lista de sessões (o mais recente abre por omissão).
const diasAbertos = new Set();
let diasIniciados = false;

function tabelaSessoes(lista) {
  if (!lista.length) return '<div class="empty">Ainda não há sessões. Carrega em “Importar”.</div>';
  // Agrupado por dia (mais recente primeiro); dentro do dia, pela hora de entrada em pista.
  const dias = new Map();
  for (const s of lista) (dias.get(s.data) || dias.set(s.data, []).get(s.data)).push(s);
  const ordem = [...dias.keys()].sort((a, b) => String(b).localeCompare(String(a)));
  if (!diasIniciados) { diasIniciados = true; diasAbertos.add(ordem[0]); }
  const corpo = ordem.map((data) => {
    const ss = dias.get(data).sort((a, b) => String(a.hora || "").localeCompare(String(b.hora || "")));
    const aberto = diasAbertos.has(data);
    const pistas = [...new Set(ss.map((s) => s.pista).filter(Boolean))].join(", ");
    const tempos = ss.map((s) => s.melhorMs).filter(Boolean);
    const melhorDia = tempos.length ? Math.min(...tempos) : null;
    return `<tr class="dia ${aberto ? "aberto" : ""}" data-dia="${esc(data)}"><td colspan="4"><span class="chev"></span><strong>${diaSemana(data)} ${dPT(data)}</strong> · ${esc(pistas || "—")}
        <span class="muted">· ${ss.length} ${ss.length === 1 ? "sessão" : "sessões"}${melhorDia ? " · melhor " + tVolta(melhorDia) : ""}</span></td></tr>`
      + ss.map((s) => `<tr class="click ${s.id === sessaoSel ? "sel" : ""}" data-sid="${s.id}" data-de="${esc(data)}" ${aberto ? "" : "hidden"}><td>${esc(s.hora?.slice(0, 5) || "—")}${soResumo(s) ? '<div class="muted falta">faltam as voltas</div>' : ""}</td>
        <td class="n">${s.nVoltas}</td><td class="n ${s.melhorMs && s.melhorMs === melhorDia ? "best" : ""}"><strong>${tVolta(s.melhorMs)}</strong></td><td class="n muted hide-m">${tVolta(s.mediaMs)}</td></tr>`).join("");
  }).join("");
  return `<table class="sessoes"><thead><tr><th>Entrada</th><th class="n">Voltas</th><th class="n">Melhor</th><th class="n hide-m">Média</th></tr></thead><tbody>${corpo}</tbody></table>`;
}

/** Abre/fecha um dia ao tocar no cabeçalho, sem redesenhar a página. */
function ligarDias(el) {
  el.querySelectorAll("tr.dia").forEach((r) => (r.onclick = () => {
    // Só um dia aberto de cada vez: abrir um fecha o que estava aberto.
    const d = r.dataset.dia, abrir = !diasAbertos.has(d);
    diasAbertos.clear();
    if (abrir) diasAbertos.add(d);
    el.querySelectorAll("tr.dia").forEach((x) => x.classList.toggle("aberto", diasAbertos.has(x.dataset.dia)));
    el.querySelectorAll("tr[data-de]").forEach((x) => { x.hidden = !diasAbertos.has(x.dataset.de); });
  }));
}

/* ---------------------------------------------------------------- sessões */
vistas.sessoes = (el) => {
  if (!kartId) return semKart(el);
  const todas = ordenarSessoes(doKart(E.sessoes));
  const nSug = sugestoesLimpeza().length;
  const modo = guardado("sessModo", "dias");
  const soCronometradas = guardado("soCron", "1") !== "0";
  // Pista: filtro comum aos dois modos ("" = todas as pistas, só no modo por dia).
  const pistas = [...new Set(todas.map((s) => s.pista).filter(Boolean))].sort();
  let pistaFiltro = guardado("rankPista", "");
  if (pistaFiltro && !pistas.includes(pistaFiltro)) pistaFiltro = "";
  const lista = todas.filter((s) => (!soCronometradas || s.melhorMs) && (!pistaFiltro || s.pista === pistaFiltro));
  if (!sessaoSel || !todas.find((s) => s.id === sessaoSel)) sessaoSel = lista[0]?.id || null;
  const diaSel = lista.find((s) => s.id === sessaoSel)?.data;
  if (diaSel && !diasAbertos.has(diaSel)) { diasAbertos.clear(); diasAbertos.add(diaSel); }

  // Modo "voltas mais rápidas": todas as voltas cronometradas, de todas as sessões, por tempo.
  const pilotos = [...new Set(todas.map((s) => s.piloto).filter(Boolean))].sort();
  // As voltas só se comparam dentro da mesma pista: aqui tem de haver uma escolhida.
  const pista = pistaFiltro || todas.find((s) => s.pista)?.pista || "";
  let piloto = guardado("rankPiloto", "");
  if (piloto && !pilotos.includes(piloto)) piloto = "";
  const daPista = todas.filter((s) => s.pista === pista && (!piloto || s.piloto === piloto));
  const diasRank = [...new Set(daPista.filter((s) => s.melhorMs).map((s) => s.data))].sort().reverse();
  let dia = guardado("rankDia", "");
  if (dia && !diasRank.includes(dia)) dia = "";
  const filtros = modo !== "voltas" ? "" : `
      <select id="rankDia"><option value="">Todos os dias</option>${diasRank.map((d) => `<option value="${esc(d)}" ${d === dia ? "selected" : ""}>${diaSemana(d)} ${dPT(d)}</option>`).join("")}</select>
      ${pilotos.length > 1 ? `<select id="rankPiloto"><option value="">Todos os pilotos</option>${pilotos.map((p) => `<option ${p === piloto ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>` : ""}`;

  el.innerHTML = `<div class="head"><h2>Sessões</h2><span class="spacer"></span>
      <button class="ghost" id="irDados">Limpar dados${nSug ? ` <span class="pill aviso">${nSug}</span>` : ""}</button>
      ${pistas.length ? `<select id="rankPista" title="Pista">${modo === "voltas" ? "" : '<option value="">Todas as pistas</option>'}${pistas.map((p) => `<option ${p === (modo === "voltas" ? pista : pistaFiltro) ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>` : ""}
      <div class="seg" role="tablist"><button data-modo="dias" class="${modo !== "voltas" ? "on" : ""}">Por dia</button><button data-modo="voltas" class="${modo === "voltas" ? "on" : ""}">Voltas mais rápidas</button></div>
      ${modo === "voltas" ? filtros : `<label class="row" style="margin:0;gap:6px"><input type="checkbox" id="soCron" style="width:auto" ${soCronometradas ? "checked" : ""}> só com voltas cronometradas</label>`}</div>
    <div class="split"><div class="card scroll" id="sessLista">${modo === "voltas"
      ? tabelaVoltas(daPista.filter((s) => !dia || s.data === dia), !!dia)
      : tabelaSessoes(lista)}</div><div class="card" id="sessDetalhe"></div></div>`;
  el.querySelectorAll(".seg [data-modo]").forEach((b) => (b.onclick = () => { guardar("sessModo", b.dataset.modo); desenhar(); }));
  if ($("#soCron")) $("#soCron").onchange = (e) => { guardar("soCron", e.target.checked ? "1" : "0"); desenhar(); };
  if ($("#rankPista")) $("#rankPista").onchange = (e) => { guardar("rankPista", e.target.value); desenhar(); };
  if ($("#rankDia")) $("#rankDia").onchange = (e) => { guardar("rankDia", e.target.value); desenhar(); };
  if ($("#rankPiloto")) $("#rankPiloto").onchange = (e) => { guardar("rankPiloto", e.target.value); desenhar(); };
  $("#irDados").onclick = () => mostrar("dados");
  ligarDias($("#sessLista"));
  el.querySelectorAll("#sessLista [data-sid]").forEach((r) => (r.onclick = () => {
    sessaoSel = r.dataset.sid;
    el.querySelectorAll("#sessLista tr").forEach((x) => x.classList.toggle("sel", x === r));
    detalhe(todas.find((s) => s.id === sessaoSel), r.dataset.volta ? Number(r.dataset.volta) : null);
    if (window.innerWidth < 900) $("#sessDetalhe").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  detalhe(todas.find((s) => s.id === sessaoSel));
};

const MAX_RANKING = 100;
const TELEM_VER = 2; // sobe quando a telemetria guardada ganha canais novos (reimportar acrescenta-os)
function tabelaVoltas(sessoes, umDia = false) {
  const todas = sessoes.flatMap((s) => (s.voltas || [])
    .filter((v) => v.tipo === "completa" && v.ms > 30000)
    .map((v) => ({ ...v, s })));
  if (!todas.length) return '<div class="empty">Sem voltas cronometradas.</div>';
  // Voltas cortadas (abaixo de 80 % do normal na pista) não entram na tabela.
  const med = medianaPorPista(todas.map((v) => [v.s.pista, v.ms]));
  const voltas = todas.filter((v) => v.ms >= med[v.s.pista] * 0.8);
  voltas.sort((a, b) => a.ms - b.ms);
  const melhor = voltas[0].ms;
  const top = voltas.slice(0, MAX_RANKING);
  return `<table class="ranking"><thead><tr><th class="n">#</th><th class="n">Tempo</th><th class="n">Dif.</th>${umDia ? "<th>Sessão</th>" : '<th>Dia</th><th class="hide-m">Sessão</th>'}<th class="n hide-m">Volta</th></tr></thead><tbody>
    ${top.map((v, i) => `<tr class="click ${i === 0 ? "best" : ""}" data-sid="${v.s.id}" data-volta="${v.n}"><td class="n muted">${i + 1}</td>
      <td class="n"><strong>${tVolta(v.ms)}</strong></td><td class="n muted">${i === 0 ? "" : "+" + ((v.ms - melhor) / 1000).toFixed(3)}</td>
      ${umDia ? "" : `<td>${diaSemana(v.s.data)} ${dPT(v.s.data)}</td>`}<td class="${umDia ? "" : "hide-m"}">${esc(v.s.hora?.slice(0, 5) || "—")}</td><td class="n hide-m">${v.n}</td></tr>`).join("")}
    </tbody></table>
    <div class="muted" style="font-size:13px;margin-top:8px">${voltas.length > MAX_RANKING ? `As ${MAX_RANKING} mais rápidas de ${voltas.length} voltas` : `${voltas.length} voltas`} de ${sessoes.length} sessões. Sem voltas de entrada e de saída.</div>`;
}

function detalhe(s, voltaSel = null) {
  const el = $("#sessDetalhe");
  if (!s) { el.innerHTML = '<div class="empty">Escolhe uma sessão.</div>'; return; }
  const voltas = s.voltas || [];
  const melhor = voltas.filter((v) => v.tipo === "completa").reduce((a, v) => (!a || v.ms < a.ms ? v : a), null);
  const comVel = voltas.some((v) => v.vmax != null);
  el.innerHTML = `
    <div class="sess-cab">
      <div class="sess-tit"><h2>${esc(s.pista || "Pista sem nome")}</h2><span class="muted">${diaSemana(s.data)} ${dPT(s.data)} · ${esc(s.hora?.slice(0, 5) || "")}</span>${soResumo(s) ? "" : '<button class="primary cta btn-partilha" id="partilhar">Partilhar</button>'}</div>
      <div class="muted sess-sub">${esc(s.piloto || "")}${s.piloto ? " · " : ""}${esc(s.ficheiro || s.id)}</div>
      ${s.pistaAuto ? `<div class="muted sess-sub">O registador gravou ${esc(s.pistaRegistador || "sem pista")}; juntada a ${esc(s.pista)} ${s.pistaAuto === "gps" ? "pela localização" : "por ser a única pista com nome"}.</div>` : ""}
    </div>
    <div class="stats">
      ${estat("Melhor volta", tVolta(s.melhorMs), s.melhorVolta != null ? "volta " + s.melhorVolta : "", "best")}
      ${estat("Média", tVolta(s.mediaMs), s.melhorMs && s.mediaMs ? "+" + ((s.mediaMs - s.melhorMs) / 1000).toFixed(3) : "")}
      ${estat("Voltas", s.nVoltas || 0, s.duracaoMs ? Math.round(s.duracaoMs / 60000) + " min" : "")}
      ${s.velMax ? estat("Vel. máxima", Math.round(s.velMax), "km/h") : ""}
      ${s.meteo ? estat("Tempo", `${n1(s.meteo.temp)} °C<span class="ico" aria-hidden="true">${meteo.icone(s.meteo)}</span>`, `${meteo.descricao(s.meteo)}<br>${meteo.piso(s.meteo)}`, "tempo" + (s.meteo.chuva3h >= 0.3 ? " molhado" : ""),
          `Às ${s.meteo.hora}h: nuvens ${s.meteo.nuvens} %, vento ${s.meteo.vento} km/h, humidade ${s.meteo.hum} %, chuva nas últimas 3 h ${n1(s.meteo.chuva3h)} mm (Open-Meteo)`)
        : s.tempAparelho != null ? estat("Ar", "≈ " + Math.round(s.tempAparelho) + " °C", "aproximada", "", "Medida pelo sensor interno do registador; ao sol pode ficar acima da temperatura do ar") : ""}
    </div>
    ${s.temTelemetria && voltas.filter((v) => v.tipo === "completa").length >= 3 ? '<div id="setores"><div class="set-cartao set-espera muted">A calcular a volta teórica…</div></div>' : ""}
    ${grafico(voltas, melhor, Math.max(300, Math.round((el.clientWidth || 600) - 40)))}
    <table class="voltas" style="margin-top:12px"><thead><tr><th>Volta</th><th class="n">Tempo</th><th class="n">Dif.</th>${comVel ? '<th class="n">Máx<span class="u">km/h</span></th><th class="n hide-m">Mín<span class="u">km/h</span></th><th class="n hide-m">Rot. máx</th>' : ""}<th></th></tr></thead><tbody>
    ${voltas.map((v) => `<tr class="${melhor && v.n === melhor.n ? "best" : ""} ${v.n === voltaSel ? "sel" : ""} ${v.tipo === "removida" ? "removida" : ""}"><td>${v.n}</td><td class="n">${tVolta(v.ms)}</td>
      <td class="n">${melhor && v.tipo === "completa" ? (v.ms === melhor.ms ? "melhor" : "+" + ((v.ms - melhor.ms) / 1000).toFixed(3)) : ""}</td>
      ${comVel ? `<td class="n"${v.vmaxPico ? ` data-vmax="${v.n}"` : ""}>${v.vmax != null ? Math.round(v.vmax) : ""}</td><td class="n hide-m">${v.vmin != null ? Math.round(v.vmin) : ""}</td><td class="n hide-m">${v.rpmMax ? v.rpmMax.toLocaleString("pt-PT") : ""}</td>` : ""}
      <td class="kind">${v.tipo === "removida" ? "removida" : v.tipo === "saida" ? "entrada" : v.tipo === "entrada" ? "saída" : ""}</td></tr>`).join("")
      || `<tr><td colspan="7" class="muted" style="white-space:normal">${soResumo(s) ? "Só chegou o resumo desta sessão. As voltas continuam no registador." : "Sem voltas registadas (sessão curta ou sem dados)."}</td></tr>`}
    </tbody></table>
    ${s.cortado ? '<div class="hint" style="margin-top:12px">O registador não chegou a fechar o ficheiro desta sessão: podem faltar as últimas voltas.</div>' : ""}
    ${s.temTelemetria ? '<div id="telem" class="telem"><div class="muted">A carregar a telemetria…</div></div>'
      : soResumo(s) ? `<div class="row" style="margin-top:12px">${nativo.disponivel() ? '<button class="primary cta" id="completar">Descarregar do registador</button>' : '<span class="hint">Descarrega outra vez com a app Android, ou importa o ficheiro ' + esc(s.ficheiro || "") + ", para completar.</span>"}</div>`
      : `<div class="hint" style="margin-top:12px">Sem telemetria guardada. Volta a importar o ficheiro ${esc(s.ficheiro || "")}.xrz para a ver aqui.</div>`}`;
  if (s.temTelemetria) mostrarTelemetria(s, voltaSel, melhor);
  if ($("#partilhar")) $("#partilhar").onclick = () => dialogoPartilha(s);
  if ($("#completar")) $("#completar").onclick = dialogoRegistador;
}

/* ---------------------------------------------------------------- partilhar */
/** Junta o que aparece na imagem. [n]: número da volta, ou null para a sessão inteira. */
async function imagemPara(s, n, comNome, historia) {
  const completas = (s.voltas || []).filter((v) => v.tipo === "completa");
  const num = n ?? s.melhorVolta, volta = completas.find((v) => v.n === num);
  let P = null;
  if (s.temTelemetria) {
    const T = await obterTelemetria(s.id).catch(() => null), tv = T?.voltas.find((v) => v.n === num);
    if (tv) P = cortarVolta(T, tv);
  }
  // A letra tem de estar carregada antes de desenhar; sem rede, segue com a do aparelho.
  await Promise.race([Promise.all(['700 40px "Barlow Condensed"', '400 20px Barlow', '600 20px Barlow'].map((f) => document.fonts.load(f))).catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  const logo = Object.assign(new Image(), { src: "icon.svg" });
  const temLogo = await Promise.race([logo.decode().then(() => true, () => false), new Promise((r) => setTimeout(r, 1500, false))]);
  const maxDe = (k) => P?.reduce((a, p) => Math.max(a, p[k]), 0);
  const comum = {
    historia, logo: temLogo ? logo : null, titulo: s.pista || "Kart", tVolta, tracado: P, site: (location.host + location.pathname).replace(/\/([^/]*\.html)?$/, ""),
    sub: [`${diaSemana(s.data)} ${dPT(s.data)}`, s.hora?.slice(0, 5), comNome ? s.piloto : ""].filter(Boolean).join(" · "),
    meteo: s.meteo ? { icone: meteo.icone(s.meteo), temp: `${Math.round(s.meteo.temp)} °C`, texto: meteo.descricao(s.meteo) } : null,
  };
  if (n != null) {
    const d = P?.[P.length - 1].d, melhor = n === s.melhorVolta;
    return partilha.desenharImagem({ ...comum, rotulo: melhor ? "Melhor volta da sessão" : `Volta ${n}`, melhor, tempo: tVolta(volta.ms),
      extra: melhor ? `Volta ${n} de ${s.nVoltas}` : `+${((volta.ms - s.melhorMs) / 1000).toFixed(3)} s para a melhor da sessão`,
      quadros: [["Vel. máxima", P ? Math.round(maxDe("vel")) : volta.vmax && Math.round(volta.vmax), "km/h"], ["Vel. mínima", P && Math.round(Math.min(...P.map((p) => p.vel))), "km/h"],
        ["Vel. média", d && Math.round((d / volta.ms) * 3600), "km/h"], ["Rotação máx.", P && maxDe("rpm") ? maxDe("rpm").toLocaleString("pt-PT") : null, "rpm"]]
        .filter(([, v]) => v).map(([a, v, u]) => [a, String(v), u]),
      grafico: P ? { tipo: "velocidade", pontos: P.map((p) => [p.d, p.vel]) } : null });
  }
  return partilha.desenharImagem({ ...comum, rotulo: "Melhor volta", melhor: true, tempo: tVolta(s.melhorMs), extra: s.melhorVolta != null ? `Volta ${s.melhorVolta} de ${s.nVoltas}` : "",
    quadros: [["Voltas", s.nVoltas, ""], ["Média", s.mediaMs ? tVolta(s.mediaMs) : null, "s"], ["Vel. máxima", s.velMax ? Math.round(s.velMax) : null, "km/h"],
      ["Em pista", s.duracaoMs ? Math.round(s.duracaoMs / 60000) : null, "min"]].filter(([, v]) => v).map(([a, v, u]) => [a, String(v), u]),
    grafico: { tipo: "voltas", voltas: completas, melhorN: s.melhorVolta } });
}

function dialogoPartilha(s) {
  const dlg = $("#dlg"), f = $("#dlgForm");
  const completas = (s.voltas || []).filter((v) => v.tipo === "completa");
  const inicial = telemEscolha.sid === s.id && completas.some((v) => v.n === telemEscolha.volta) ? telemEscolha.volta : s.melhorVolta;
  f.innerHTML = `<h2>Partilhar</h2>
    <div class="seg" id="ptTipo">${completas.length ? '<button type="button" class="on" data-t="volta">Volta</button>' : ""}<button type="button" class="${completas.length ? "" : "on"}" data-t="sessao">Sessão</button></div>
    <div class="seg" id="ptFormato" role="group" aria-label="Formato">${[["publicacao", "Publicação"], ["historia", "História"]].map(([k, t]) => `<button type="button" class="${guardado("partilhaFormato", "publicacao") === k ? "on" : ""}" data-f="${k}">${t}</button>`).join("")}</div>
    <select id="ptVolta" aria-label="Volta" ${completas.length ? "" : "hidden"}>${completas.map((v) => `<option value="${v.n}" ${v.n === inicial ? "selected" : ""}>Volta ${v.n} · ${tVolta(v.ms)}${v.n === s.melhorVolta ? " (melhor)" : ""}</option>`).join("")}</select>
    ${s.piloto ? `<label class="row pt-nome"><input type="checkbox" id="ptNome" ${guardado("partilhaNome", "0") === "1" ? "checked" : ""}> Mostrar o nome do piloto</label>` : ""}
    <div class="pt-ver"><img id="ptImg" alt="Imagem para partilhar" hidden></div>
    <p class="muted" id="ptMsg" role="status"></p>
    <div class="actions"><button value="cancel" class="ghost">Fechar</button><button type="button" class="ghost" id="ptGuardar" disabled>Descarregar</button><button type="button" class="primary cta" id="ptEnviar" disabled>Partilhar</button></div>`;
  f.onsubmit = null;
  let blob = null, vez = 0, url = null;
  const msg = (t) => { if ($("#ptMsg")) $("#ptMsg").textContent = t; };
  const tipo = () => $("#ptTipo .on").dataset.t;
  const historia = () => $("#ptFormato .on").dataset.f === "historia";
  const nome = () => `kart-enchemais-${(s.pista || "").normalize("NFD").replace(/[^A-Za-z0-9]+/g, "").slice(0, 16).toLowerCase() || "pista"}-${s.data}-${tipo() === "volta" ? "volta" + $("#ptVolta").value : "sessao" + (s.hora || "").slice(0, 5).replace(":", "")}${historia() ? "-historia" : ""}.jpg`;
  // A imagem fica pronta antes do toque: o browser só deixa partilhar logo a seguir a um toque.
  const refazer = async () => {
    const eu = ++vez;
    blob = null; $("#ptEnviar").disabled = $("#ptGuardar").disabled = true; msg("A criar a imagem…");
    try {
      const b = await partilha.paraJpeg(await imagemPara(s, tipo() === "volta" ? Number($("#ptVolta").value) : null, Boolean($("#ptNome")?.checked), historia()));
      if (eu !== vez || !$("#ptImg")) return;
      blob = b;
      if (url) URL.revokeObjectURL(url);
      $("#ptImg").src = url = URL.createObjectURL(b); $("#ptImg").hidden = false; msg("");
      $("#ptEnviar").disabled = $("#ptGuardar").disabled = false;
    } catch (e) { console.error(e); if (eu === vez) msg("Não consegui criar a imagem: " + e.message); }
  };
  const naApp = async (cmd) => {
    if (versaoInstalada() < VERSAO_PARTILHA) return msg("Para partilhar daqui, atualiza a app em Conta › App Android.");
    try { await nativo.pedir(cmd, { nome: nome(), b64: await partilha.paraB64(blob) }, cmd); if (cmd === "guardarImagem") msg("Guardada nas imagens do telemóvel."); }
    catch (e) { msg(e.message); }
  };
  const descarregar = () => {
    const a = Object.assign(document.createElement("a"), { href: url, download: nome() });
    a.click(); msg("Imagem descarregada.");
  };
  $("#ptGuardar").onclick = () => (nativo.disponivel() ? naApp("guardarImagem") : descarregar());
  $("#ptEnviar").onclick = async () => {
    if (nativo.disponivel()) return naApp("partilhar");
    const ficheiro = new File([blob], nome(), { type: "image/jpeg" });
    if (!navigator.canShare?.({ files: [ficheiro] })) { descarregar(); return msg("Este browser não partilha imagens diretamente: ficou descarregada."); }
    try { await navigator.share({ files: [ficheiro] }); } catch (e) { if (e.name !== "AbortError") msg("Não consegui partilhar. Podes descarregar a imagem."); }
  };
  f.querySelectorAll("#ptTipo button").forEach((b) => (b.onclick = () => {
    f.querySelectorAll("#ptTipo button").forEach((x) => x.classList.toggle("on", x === b));
    $("#ptVolta").hidden = tipo() !== "volta"; refazer();
  }));
  f.querySelectorAll("#ptFormato button").forEach((b) => (b.onclick = () => {
    f.querySelectorAll("#ptFormato button").forEach((x) => x.classList.toggle("on", x === b));
    guardar("partilhaFormato", b.dataset.f); refazer();
  }));
  $("#ptVolta").onchange = refazer;
  if ($("#ptNome")) $("#ptNome").onchange = (e) => { guardar("partilhaNome", e.target.checked ? "1" : "0"); refazer(); };
  dlg.addEventListener("close", () => { vez++; if (url) URL.revokeObjectURL(url); }, { once: true });
  dlg.showModal();
  refazer();
}

/* ---------------------------------------------------------------- telemetria */
const cacheTelem = new Map();
let telemEscolha = { sid: null, volta: null, comp: null };

async function obterTelemetria(id) {
  // A chave inclui a versão: depois de reimportar não se reaproveita a telemetria antiga em memória.
  const ver = (E.sessoes || []).find((x) => x.id === id)?.telemVer || 1, chave = `${id}:${ver}`;
  if (cacheTelem.has(chave)) return cacheTelem.get(chave);
  const d = await db.ler("telemetria", id);
  if (!d) return null;
  const T = { ...d, vel: limparVel(deB64(d.vel, Uint16Array), d.hz), rpm: deB64(d.rpm, Uint16Array), x: deB64(d.x, Int16Array), y: deB64(d.y, Int16Array),
    ax: deB64(d.ax, Int8Array), ay: deB64(d.ay, Int8Array),
    gz: d.gz ? deB64(d.gz, Int16Array) : null, alt: d.alt ? deB64(d.alt, Int16Array) : null,
    t1: d.t1 ? deB64(d.t1, Int16Array) : null, t2: d.t2 ? deB64(d.t2, Int16Array) : null };
  if ((d.v || 1) >= ver) cacheTelem.set(chave, T);
  return T;
}

/** Amostras de uma volta, com distância percorrida (m) e tempo desde o início da volta (s). */
function cortarVolta(T, v, ref = T) {
  const passo = 1000 / T.hz;
  // Cada sessão guarda posições relativas ao seu próprio centro: passa-se para o referencial da volta principal.
  const dx = (T.lon0 - ref.lon0) * 111320 * Math.cos(ref.lat0 * Math.PI / 180), dy = (T.lat0 - ref.lat0) * 110574;
  const i0 = Math.max(0, Math.round((v.fim - v.ms - T.t0) / passo)), i1 = Math.min(T.n - 1, Math.round((v.fim - T.t0) / passo));
  const P = [];
  let d = 0;
  for (let i = i0; i <= i1; i++) {
    if (P.length) d += ((T.vel[i] + T.vel[i - 1]) / 2 / 36) * (passo / 1000);
    P.push({ d, t: (i - i0) * passo / 1000, vel: T.vel[i] / 10, rpm: T.rpm[i], x: T.x[i] / 10 + dx, y: T.y[i] / 10 + dy, ax: T.ax[i] / 50, ay: T.ay[i] / 50,
      gz: T.gz ? T.gz[i] / 10 : NaN, alt: T.alt ? T.alt[i] / 10 + (T.altRef || 0) : NaN,
      t1: T.t1 && T.t1[i] !== -32768 ? T.t1[i] / 10 : NaN, t2: T.t2 && T.t2[i] !== -32768 ? T.t2[i] / 10 : NaN });
  }
  return P;
}

const naDist = (P, d) => { // amostra mais próxima de uma distância (pesquisa binária)
  let lo = 0, hi = P.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (P[m].d < d) lo = m + 1; else hi = m; }
  return lo > 0 && d - P[lo - 1].d < P[lo].d - d ? lo - 1 : lo;
};

/** Setores analisados à volta desta sessão, iguais para todas as contas. Sem rede ou sem dados: lista vazia. */
function obterSetores(T) {
  const q = quadrado(T.lat0, T.lon0);
  if (!setoresZona.has(q)) setoresZona.set(q, db.lerSetores(q).catch((e) => { console.warn("Setores:", e.message); setoresZona.delete(q); return []; }));
  return setoresZona.get(q);
}

/** Volta teórica num cartão pequeno, com o mapa; ao carregar, uma janela com todos os setores (a página não se mexe). */
async function mostrarSetores(s, T) {
  const caixa = $("#setores");
  if (!caixa || caixa.dataset.feito) return;
  caixa.dataset.feito = "1";
  const pistas = T ? await obterSetores(T) : [];
  if (caixa !== $("#setores")) return; // entretanto mudou de sessão
  let R = null;
  try { R = T && calcularSetores(T, (s.voltas || []).filter((v) => v.tipo === "completa").map((v) => v.n), pistas); } catch (e) { console.error(e); }
  if (!R) { caixa.remove(); return; }
  const s2 = (v) => v.toFixed(2), perde = R.melhor.tempos.map((t, i) => t - R.melhores[i].s), ganho = R.melhor.s - R.teorica;
  const piores = perde.map((v, i) => [v, i + 1]).sort((a, b) => b[0] - a[0]).slice(0, 2).filter(([v]) => v >= 0.05);
  caixa.innerHTML = `<button type="button" class="set-cartao">${mapaSetores(R, piores.map(([, n]) => n))}
      <span class="set-res"><span class="set-rot">Volta teórica</span>
        <span class="set-val">${tVolta(Math.round(R.teorica * 100) * 10).slice(0, -1)}${ganho >= 0.005 ? `<small>−${s2(ganho)} s</small>` : ""}</span>
        <span class="muted">${piores.length ? `Perdes mais: ${piores.map(([v, n]) => `<b>${n}</b> <span class="mau">+${s2(v)}</span>`).join(" · ")}` : "Perto do melhor em tudo"}</span>
        <span class="set-abrir">Ver os ${R.melhores.length} setores</span></span></button>`;
  caixa.firstElementChild.onclick = () => {
    const dlg = $("#dlg"), f = $("#dlgForm");
    f.innerHTML = `<h2>Setores</h2>
    <div class="set-tudo"><div class="set-grid">${mapaSetores(R)}
    <table class="setores"><thead><tr><th>Setor</th><th class="n">Melhor</th><th class="n">Na volta ${R.melhor.n}</th><th class="n">Perde</th></tr></thead><tbody>
      ${R.melhores.map((m, i) => `<tr><td><b>${i + 1}</b></td><td class="n">${s2(m.s)}<small>volta ${m.n}</small></td><td class="n">${s2(R.melhor.tempos[i])}</td><td class="n ${perde[i] < 0.005 ? "rec" : piores.some(([, n]) => n === i + 1) ? "mau" : "muted"}">${perde[i] < 0.005 ? "melhor" : "+" + s2(perde[i])}</td></tr>`).join("")}
      <tr class="teo"><td>Volta</td><td class="n">${s2(R.teorica)}<small>teórica</small></td><td class="n">${s2(R.melhor.s)}</td><td class="n">${ganho >= 0.005 ? "+" + s2(ganho) : "—"}</td></tr>
    </tbody></table></div>
    <details class="set-todas"${innerWidth >= 1200 ? " open" : ""}><summary>Todas as voltas por setor</summary><div class="tbl"><table class="setores"><thead><tr><th>Volta</th>${R.melhores.map((_, i) => `<th class="n">${i + 1}</th>`).join("")}</tr></thead><tbody>
      ${R.voltas.map((v) => `<tr class="${v === R.melhor ? "best" : ""}"><td>${v.n}</td>${v.tempos.map((t, i) => `<td class="n ${R.melhores[i].n === v.n ? "rec" : ""}">${s2(t)}</td>`).join("")}</tr>`).join("")}
    </tbody></table></div></details></div>
    <div class="hint">Cada curva é um setor e cada reta entre curvas é outro${R.conhecida ? ", nos mesmos sítios em todas as sessões desta pista" : ". As curvas são encontradas pela trajetória das tuas voltas"}. O registador não grava setores: são calculados pelo GPS, com um erro de alguns centésimos em cada um.</div>
    <div class="actions"><button value="cancel" class="primary">Fechar</button></div>`;
    f.onsubmit = null;
    dlg.classList.add("larga");
    dlg.addEventListener("close", () => dlg.classList.remove("larga"), { once: true });
    dlg.showModal();
    dlg.scrollTop = 0;
  };
}

/** Traçado com os setores numerados, em duas cores alternadas. Com [realce], o mapa pequeno: só esses setores a cor. */
function mapaSetores(R, realce = null) {
  const pts = R.traco.flat(), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), M = realce ? 10 : 22, k = (realce ? 96 : 256) / Math.max(x1 - x0, y1 - y0, 1);
  const W = (x1 - x0) * k + 2 * M, H = (y1 - y0) * k + 2 * M, X = (p) => (M + (p[0] - x0) * k).toFixed(1), Y = (p) => (H - M - (p[1] - y0) * k).toFixed(1);
  const cor = (i) => (realce ? (realce.includes(i + 1) ? "pior" : "base") : i % 2 ? "par" : "impar");
  const ordem = R.traco.map((_, i) => i).sort((a, b) => (cor(a) === "pior") - (cor(b) === "pior")); // os realçados por cima
  return `<svg class="${realce ? "set-mini" : "set-mapa"}" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" role="img" aria-label="${realce ? "Onde a melhor volta perde mais tempo" : "Setores da pista"}">
    ${ordem.map((i) => `<path d="${R.traco[i].map((p, j) => `${j ? "L" : "M"}${X(p)},${Y(p)}`).join("")}" class="${cor(i)}"/>`).join("")}
    <circle cx="${X(R.traco[0][0])}" cy="${Y(R.traco[0][0])}" r="${realce ? 2.5 : 5}" class="meta"><title>Linha de meta</title></circle>
    ${R.traco.map((t, i) => { if (realce && !realce.includes(i + 1)) return ""; const p = t[t.length >> 1]; return `<g transform="translate(${X(p)},${Y(p)})"><circle r="${realce ? 8 : 9}"/><text y="4" text-anchor="middle">${i + 1}</text></g>`; }).join("")}
  </svg>`;
}

async function mostrarTelemetria(s, voltaSel, melhor) {
  const caixa = $("#telem");
  let T;
  try { T = await obterTelemetria(s.id); } catch (e) { console.error(e); }
  if (caixa !== $("#telem")) return; // entretanto mudou de sessão
  mostrarSetores(s, T);
  if (!T) { caixa.innerHTML = '<div class="muted">Não consegui carregar a telemetria desta sessão.</div>'; return; }
  for (const v of (s.voltas || []).filter((x) => x.vmaxPico)) { // máxima sem o pico do GPS
    const tv = T.voltas.find((x) => x.n === v.n), cel = document.querySelector(`#sessDetalhe [data-vmax="${v.n}"]`);
    if (tv && cel) cel.textContent = Math.round(Math.max(...cortarVolta(T, tv).map((p) => p.vel)));
  }
  const voltas = T.voltas.filter((v) => v.ms > 0);
  const tipoDe = (v) => (s.voltas || []).find((x) => x.n === v.n)?.tipo;
  const nome = (v) => `Volta ${v.n} · ${tVolta(v.ms)}${melhor && v.n === melhor.n ? " (melhor)" : tipoDe(v) === "saida" ? " (entrada)" : tipoDe(v) === "entrada" ? " (saída)" : tipoDe(v) === "removida" ? " (removida)" : ""}`;
  // Voltas de outras sessões na mesma pista: a melhor de sempre e a melhor do dia.
  const naPista = (E.sessoes || []).filter((x) => x.kartId === s.kartId && x.pista === s.pista && x.melhorMs);
  // Voltas cortadas (ex.: 16 s numa pista de 50 s) não contam: abaixo de 80 % da mediana das melhores.
  const mediana = naPista.map((x) => x.melhorMs).sort((a, b) => a - b)[Math.floor(naPista.length / 2)] || 0;
  const comTel = naPista.filter((x) => x.temTelemetria && x.melhorVolta != null && x.melhorMs >= mediana * 0.8);
  const melhorDe = (l) => l.reduce((a, x) => (!a || x.melhorMs < a.melhorMs ? x : a), null);
  const externas = [];
  const sempre = melhorDe(comTel), doDia = melhorDe(comTel.filter((x) => x.data === s.data));
  if (sempre && sempre.id !== s.id) externas.push({ chave: `${sempre.id}|${sempre.melhorVolta}`, sess: sempre, rotulo: "Melhor de sempre" });
  if (doDia && doDia.id !== s.id && doDia !== sempre) externas.push({ chave: `${doDia.id}|${doDia.melhorVolta}`, sess: doDia, rotulo: "Melhor do dia" });
  const quando = (x) => `${diaSemana(x.data)} ${dPT(x.data).slice(0, 5)} ${(x.hora || "").slice(0, 5)}`;
  if (telemEscolha.sid !== s.id || voltaSel != null) {
    const a = voltaSel ?? melhor?.n ?? voltas[0]?.n;
    telemEscolha = { sid: s.id, volta: a, comp: melhor && a !== melhor.n ? String(melhor.n) : externas[0]?.chave || null };
  }
  const va = voltas.find((v) => v.n === telemEscolha.volta) || voltas[0];
  if (!va) { caixa.innerHTML = '<div class="muted">A telemetria não tem voltas.</div>'; return; }
  const A = cortarVolta(T, va);
  let B = null, nomeB = "", tempoB = null, arB = null;
  // Com duas voltas, a temperatura do ar de cada uma ajuda a explicar diferenças.
  const ar = (x) => !B || !x ? "" : x.meteo ? ` · ${meteo.icone(x.meteo)} ${Math.round(x.meteo.temp)} °C${x.meteo.chuva3h >= 0.3 ? " · molhado" : ""}`
    : x.tempAparelho != null ? ` · ≈ ${Math.round(x.tempAparelho)} °C` : "";
  const ext = externas.find((e) => e.chave === telemEscolha.comp);
  if (ext) {
    let TB = null;
    try { TB = await obterTelemetria(ext.sess.id); } catch (e) { console.error(e); }
    if (caixa !== $("#telem")) return;
    const v = TB?.voltas.find((x) => x.n === ext.sess.melhorVolta);
    if (v) { B = cortarVolta(TB, v, T); nomeB = ext.rotulo; tempoB = v.ms; arB = ext.sess; }
  } else {
    const vb = voltas.find((v) => String(v.n) === telemEscolha.comp && v !== va);
    if (vb) { B = cortarVolta(T, vb); nomeB = `Volta ${vb.n}`; tempoB = vb.ms; arB = s; }
  }
  // Gráficos desenhados à largura real (texto legível no telemóvel).
  caixa.innerHTML = `
    <h3 style="margin-top:18px">Telemetria</h3>
    <div class="telem-esc">
      <div class="esc-linha"><label for="telVolta">Volta</label><select id="telVolta">${voltas.map((v) => `<option value="${v.n}" ${v === va ? "selected" : ""}>${nome(v)}</option>`).join("")}</select></div>
      <div class="esc-linha"><label>Comparar com</label>
        <div class="comp-chips">
          <button type="button" class="chip ${!telemEscolha.comp ? "on" : ""}" data-comp="">Nenhuma</button>
          ${externas.map((e) => `<button type="button" class="chip ${e.chave === telemEscolha.comp ? "on" : ""}" data-comp="${esc(e.chave)}">${e.rotulo}<small>${tVolta(e.sess.melhorMs)} · ${quando(e.sess)}</small></button>`).join("")}
          <select id="telComp" class="chip ${B && !ext ? "on" : ""}" aria-label="Outra volta desta sessão"><option value="">Outra volta desta sessão…</option>
            ${voltas.filter((v) => v !== va).map((v) => `<option value="${v.n}" ${String(v.n) === telemEscolha.comp ? "selected" : ""}>${nome(v)}</option>`).join("")}</select>
        </div></div>
    </div>
    <div class="telem-grid">
      <div class="telem-mapa"><div class="telem-fixo">
        <table class="leit" id="telLeitura">
          <thead><tr><th data-k="d">—</th><th>km/h</th><th>rpm</th><th>g lat.</th><th>°/s</th></tr></thead>
          <tbody>
            <tr class="la"><td><span class="sw"></span><b>Volta ${va.n}</b><small>${tVolta(va.ms)}${ar(s)}</small></td><td data-k="vel">—</td><td data-k="rpm">—</td><td data-k="ay">—</td><td data-k="gz">—</td></tr>
            ${B ? `<tr class="lb"><td><span class="sw"></span><b>${esc(nomeB)}</b><small>${tVolta(tempoB)}${ar(arB)}</small></td><td data-k="vel">—</td><td data-k="rpm">—</td><td data-k="ay">—</td><td data-k="gz">—</td></tr>` : ""}
          </tbody>
        </table>
        <div class="leit-dif" id="telDif">${B ? "Toca nos gráficos para comparar as duas voltas nesse ponto." : "Toca nos gráficos para ver os valores nesse ponto."}</div>
        ${mapaVolta(A, B)}
      </div></div>
      <div class="telem-graf" id="telGraf"></div>
    </div>
    <div class="hint">Gráficos ao longo da distância da volta. Velocidade e traçado pelo GPS (10 vezes por segundo); as forças G vêm do acelerómetro do aparelho.${B ? " A diferença de tempo fica acima de zero quando a volta escolhida vai mais lenta do que a de comparação." : ""}</div>`;
  const barra = document.querySelector(".topbar");
  if (barra) document.documentElement.style.setProperty("--topo", barra.offsetHeight + "px");
  const graf = $("#telGraf");
  TG.W = Math.max(280, Math.round(graf.clientWidth || 640));
  graf.innerHTML = grafTelem("Velocidade", "km/h", A, B, (p) => p.vel) + grafTelem("Rotações", "rpm", A, B, (p) => p.rpm)
    + grafTelem("Força G lateral", "g", A, B, (p) => p.ay, true) + grafTelem("Travagem / aceleração", "g", A, B, (p) => p.ax, true)
    + (T.gz ? grafTelem("Rotação do kart em curva", "°/s", A, B, (p) => p.gz, true) : "")
    + (T.t1 ? grafTelem("Temperatura 1", "°C", A, B, (p) => p.t1) : "") + (T.t2 ? grafTelem("Temperatura 2", "°C", A, B, (p) => p.t2) : "")
    + (T.alt ? grafTelem("Altitude (GPS, aproximada)", "m", A, B, (p) => p.alt) : "")
    + (B ? grafDelta(A, B) : "") + diagramaGG(A, B);
  $("#telVolta").onchange = (e) => { telemEscolha.volta = Number(e.target.value); if (telemEscolha.comp === String(telemEscolha.volta)) telemEscolha.comp = null; mostrarTelemetria(s, null, melhor); };
  $("#telComp").onchange = (e) => { telemEscolha.comp = e.target.value || null; mostrarTelemetria(s, null, melhor); };
  caixa.querySelectorAll(".comp-chips button[data-comp]").forEach((b) => (b.onclick = () => { telemEscolha.comp = b.dataset.comp || null; mostrarTelemetria(s, null, melhor); }));
  ligarCursor(caixa, A, B, `Volta ${va.n}`, nomeB);
}

const TG = { W: 640, H: 120, l: 44, r: 6, t: 18, b: 8 };
function eixoDist(P, B) { return Math.max(P[P.length - 1].d, B ? B[B.length - 1].d : 0) || 1; }

function caminho(P, f, x, y) {
  let s = "";
  for (let i = 0; i < P.length; i++) s += `${i ? "L" : "M"}${x(P[i].d).toFixed(1)},${y(f(P[i])).toFixed(1)}`;
  return s;
}

function grafTelem(titulo, unid, A, B, f, simetrico = false) {
  const D = eixoDist(A, B);
  const vals = [...A, ...(B || [])].map(f).filter(isFinite);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (simetrico) { const m = Math.max(Math.abs(lo), Math.abs(hi), 0.5); lo = -m; hi = m; }
  else { lo = Math.max(0, lo - (hi - lo) * 0.05); hi += (hi - lo) * 0.05; }
  if (hi - lo < 1e-6) hi = lo + 1;
  const { W, H, l, r, t, b } = TG;
  const x = (d) => l + (d / D) * (W - l - r), y = (v) => t + (1 - (v - lo) / (hi - lo)) * (H - t - b);
  const fmt = (v) => (unid === "g" || unid === "m" && hi - lo < 10 ? v.toLocaleString("pt-PT", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : Math.round(v).toLocaleString("pt-PT"));
  const marcas = simetrico ? [lo, 0, hi] : [lo, (lo + hi) / 2, hi];
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" class="tg" data-lo="${lo}" data-hi="${hi}" role="img" aria-label="${titulo}">
    <text x="${l}" y="12" class="tg-tit">${titulo} (${unid})</text>
    ${marcas.map((m) => `<line x1="${l}" x2="${W - r}" y1="${y(m)}" y2="${y(m)}" stroke="var(--line)"/><text x="${l - 5}" y="${y(m) + 4}" text-anchor="end">${fmt(m)}</text>`).join("")}
    ${B ? `<path d="${caminho(B, f, x, y)}" fill="none" stroke="var(--comp)" stroke-width="1.3"/>` : ""}
    <path d="${caminho(A, f, x, y)}" fill="none" stroke="var(--accent)" stroke-width="1.6"/>
    <line class="cur" x1="-10" x2="-10" y1="${t}" y2="${H - b}" stroke="var(--ink)" stroke-width="1" opacity=".5"/>
  </svg>`;
}

/** Diferença de tempo acumulada (volta A − volta B) à mesma distância. */
function deltaTempos(A, B) {
  const escala = B[B.length - 1].d / A[A.length - 1].d; // as distâncias por GPS diferem um pouco de volta para volta
  return A.map((p) => ({ d: p.d, v: p.t - tempoNaDist(B, p.d * escala) }));
}

/** Tempo (s) a que uma volta passou numa distância, interpolado entre amostras. */
function tempoNaDist(P, d) {
  let lo = 0, hi = P.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (P[m].d < d) lo = m + 1; else hi = m; }
  if (lo === 0) return P[0].t;
  const a = P[lo - 1], b = P[lo], f = b.d > a.d ? (d - a.d) / (b.d - a.d) : 0;
  return a.t + (b.t - a.t) * Math.min(1, Math.max(0, f));
}

function grafDelta(A, B) {
  const Dl = deltaTempos(A, B);
  const m = Math.max(0.2, ...Dl.map((p) => Math.abs(p.v)));
  const { W, H, l, r, t, b } = TG, D = eixoDist(A, B);
  const x = (d) => l + (d / D) * (W - l - r), y = (v) => t + (1 - (v + m) / (2 * m)) * (H - t - b);
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" class="tg" role="img" aria-label="Diferença de tempo">
    <text x="${l}" y="12" class="tg-tit">Diferença de tempo (s)</text>
    ${[-m, 0, m].map((v) => `<line x1="${l}" x2="${W - r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${l - 5}" y="${y(v) + 4}" text-anchor="end">${v > 0 ? "+" : ""}${v.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</text>`).join("")}
    <path d="${caminho(Dl, (p) => p.v, x, y)}" fill="none" stroke="var(--ink)" stroke-width="1.6"/>
    <line class="cur" x1="-10" x2="-10" y1="${t}" y2="${H - b}" stroke="var(--ink)" stroke-width="1" opacity=".5"/>
  </svg>`;
}

function mapaVolta(A, B) {
  const pts = [...A, ...(B || [])];
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const S = 300, M = 12, esc = (S - 2 * M) / Math.max(x1 - x0, y1 - y0, 1);
  const ox = (S - (x1 - x0) * esc) / 2, oy = (S - (y1 - y0) * esc) / 2;
  const X = (p) => (ox + (p.x - x0) * esc).toFixed(1), Y = (p) => (S - oy - (p.y - y0) * esc).toFixed(1);
  const vs = A.map((p) => p.vel), vmin = Math.min(...vs), vmax = Math.max(...vs);
  const cor = (v) => `hsl(${Math.round(((v - vmin) / Math.max(vmax - vmin, 1)) * 130)},75%,48%)`;
  let seg = "";
  for (let i = 1; i < A.length; i++) seg += `<line x1="${X(A[i - 1])}" y1="${Y(A[i - 1])}" x2="${X(A[i])}" y2="${Y(A[i])}" stroke="${cor(A[i].vel)}"/>`;
  const fundo = B ? `<path d="${B.map((p, i) => `${i ? "L" : "M"}${X(p)},${Y(p)}`).join("")}" fill="none" stroke="var(--comp)" stroke-width="2" opacity=".7"/>` : "";
  window.__mapa = { X, Y };
  return `<svg viewBox="0 0 ${S} ${S}" width="100%" role="img" aria-label="Traçado da volta">
    ${fundo}<g stroke-width="4" stroke-linecap="round">${seg}</g>
    <circle cx="${X(A[0])}" cy="${Y(A[0])}" r="5" fill="none" stroke="var(--ink)" stroke-width="2"><title>Linha de meta</title></circle>
    <circle class="cur-b" r="5" cx="-20" cy="-20" fill="var(--comp)"/><circle class="cur-a" r="6" cx="-20" cy="-20" fill="var(--ink)" stroke="var(--panel)" stroke-width="2"/>
  </svg>
  <div class="telem-escala"><span>${Math.round(vmin)} km/h</span><span class="barra-vel"></span><span>${Math.round(vmax)} km/h</span></div>`;
}

/** Diagrama G-G: força lateral × travagem/aceleração; mostra quanto do limite de aderência se usa. */
function diagramaGG(A, B) {
  const S = 220, c = S / 2, m = Math.max(1.5, ...A.map((p) => Math.hypot(p.ax, p.ay)).filter(isFinite)) * 1.05, k = (c - 14) / m;
  const pt = (p) => `${(c + p.ay * k).toFixed(1)},${(c - p.ax * k).toFixed(1)}`;
  const nuvem = (P, cor, r, op) => P.filter((_, i) => i % 2 === 0).map((p) => `<circle cx="${pt(p).split(",")[0]}" cy="${pt(p).split(",")[1]}" r="${r}" fill="${cor}" opacity="${op}"/>`).join("");
  const aneis = [0.5, 1, 1.5, 2].filter((g) => g <= m);
  return `<div class="gg"><div class="tg-tit-html">Diagrama G-G</div>
    <svg viewBox="0 0 ${S} ${S}" width="100%" class="tg" role="img" aria-label="Diagrama G-G">
      ${aneis.map((g) => `<circle cx="${c}" cy="${c}" r="${g * k}" fill="none" stroke="var(--line)"/><text x="${c + g * k * 0.71 + 2}" y="${c - g * k * 0.71 - 2}">${g.toLocaleString("pt-PT")} g</text>`).join("")}
      <line x1="${c}" x2="${c}" y1="8" y2="${S - 8}" stroke="var(--line)"/><line y1="${c}" y2="${c}" x1="8" x2="${S - 8}" stroke="var(--line)"/>
      ${B ? nuvem(B, "var(--comp)", 1.6, 0.45) : ""}${nuvem(A, "var(--accent)", 1.8, 0.7)}
      <circle class="cur-gg" r="4.5" cx="-20" cy="-20" fill="var(--ink)" stroke="var(--panel)" stroke-width="1.5"/>
      <text x="${c}" y="12" text-anchor="middle">aceleração</text><text x="${c}" y="${S - 3}" text-anchor="middle">travagem</text>
    </svg></div>`;
}

function ligarCursor(caixa, A, B, rotA = "", rotB = "") {
  const graf = caixa.querySelector("#telGraf"), leitura = caixa.querySelector("#telLeitura");
  const { X, Y } = window.__mapa;
  const D = eixoDist(A, B), { W, l, r } = TG;
  const curA = caixa.querySelector(".cur-a"), curB = caixa.querySelector(".cur-b");
  const escala = B ? B[B.length - 1].d / A[A.length - 1].d : 1;
  const mover = (ev) => {
    const svg = graf.querySelector("svg"), rc = svg.getBoundingClientRect();
    const xv = ((ev.clientX - rc.left) / rc.width) * W;
    const d = Math.max(0, Math.min(D, ((xv - l) / (W - l - r)) * D));
    graf.querySelectorAll(".cur").forEach((c) => { c.setAttribute("x1", xv); c.setAttribute("x2", xv); });
    const p = A[naDist(A, d)];
    curA.setAttribute("cx", X(p)); curA.setAttribute("cy", Y(p));
    const gg = caixa.querySelector(".cur-gg"), sv = gg?.ownerSVGElement;
    if (gg) { const S = 220, c = S / 2, m = Math.max(1.5, ...A.map((q) => Math.hypot(q.ax, q.ay)).filter(isFinite)) * 1.05, k = (c - 14) / m;
      gg.setAttribute("cx", c + p.ay * k); gg.setAttribute("cy", c - p.ax * k); }
    const dec = (v, n) => v.toLocaleString("pt-PT", { minimumFractionDigits: n, maximumFractionDigits: n });
    const encher = (linha, q) => {
      if (!linha) return;
      const set = (k, v) => { const c = linha.querySelector(`[data-k="${k}"]`); if (c) c.textContent = v; };
      set("vel", Math.round(q.vel)); set("rpm", q.rpm.toLocaleString("pt-PT")); set("ay", dec(Math.abs(q.ay), 1));
      set("gz", isFinite(q.gz) ? Math.round(Math.abs(q.gz)) : "—");
    };
    leitura.querySelector('[data-k="d"]').textContent = `${Math.round(p.d)} m`;
    encher(leitura.querySelector(".la"), p);
    if (B) {
      const q = B[naDist(B, d * escala)];
      curB.setAttribute("cx", X(q)); curB.setAttribute("cy", Y(q));
      encher(leitura.querySelector(".lb"), q);
      // Realça o valor maior de cada coluna (velocidade e rotações).
      for (const k of ["vel", "rpm"]) {
        const a = leitura.querySelector(`.la [data-k="${k}"]`), b = leitura.querySelector(`.lb [data-k="${k}"]`);
        a.classList.toggle("mais", p[k] > q[k]); b.classList.toggle("mais", q[k] > p[k]);
      }
      const dt = p.t - tempoNaDist(B, d * escala);
      const dif = caixa.querySelector("#telDif");
      dif.innerHTML = Math.abs(dt) < 0.005 ? "Neste ponto as duas voltas vão empatadas."
        : `Neste ponto a <b class="ta">${esc(rotA)}</b> vai <b class="${dt > 0 ? "pior" : "melhor"}">${dec(Math.abs(dt), 2)} s ${dt > 0 ? "atrás" : "à frente"}</b> da ${esc(rotB.replace(/^Melhor/, "melhor"))}.`;
    } else caixa.querySelector("#telDif").textContent = "";
  };
  graf.addEventListener("pointermove", mover);
  graf.addEventListener("pointerdown", mover);
}

const estat = (rot, val, sub = "", cls = "", title = "") =>
  `<div class="stat ${cls}" ${title ? `title="${esc(title)}"` : ""}><div class="r">${rot}</div><div class="v">${val}</div><div class="s">${sub || "&nbsp;"}</div></div>`;

/** Tempos por volta. Voltas muito lentas (paragens, bandeiras) ficam no fundo, marcadas, sem esmagar o resto. */
function grafico(voltas, melhor, W = 560) {
  const pts = voltas.filter((v) => v.tipo === "completa");
  if (pts.length < 2) return "";
  const H = W < 420 ? 140 : 160, P = { l: 52, r: 14, t: 24, b: 24 };
  const ord = pts.map((v) => v.ms).sort((a, b) => a - b), med = ord[Math.floor(ord.length / 2)];
  const normais = ord.filter((ms) => ms <= med * 1.08);
  const lo = normais[0], hiN = normais[normais.length - 1], amp = Math.max(hiN - lo, 400), hi = lo + amp * 1.12;
  const x = (i) => P.l + (i / (pts.length - 1)) * (W - P.l - P.r);
  const y = (ms) => P.t + (Math.min(ms, hi) - lo) / (hi - lo) * (H - P.t - P.b);
  const linha = pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v.ms).toFixed(1)}`).join("");
  const area = `${linha}L${x(pts.length - 1).toFixed(1)},${H - P.b}L${x(0).toFixed(1)},${H - P.b}Z`;
  const marcas = [lo, lo + amp / 2, lo + amp];
  const eMelhor = (v) => melhor && v.n === melhor.n;
  const lentas = pts.filter((v) => v.ms > hi);
  return `<div class="graf-voltas"><svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Tempos por volta">
    <defs><linearGradient id="gvA" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".28"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
    ${marcas.map((t) => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)" stroke-dasharray="3 4"/><text x="${P.l - 8}" y="${y(t) + 4}" text-anchor="end">${tVolta(Math.round(t))}</text>`).join("")}
    <path d="${area}" fill="url(#gvA)"/>
    <path d="${linha}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    ${pts.map((v, i) => {
      const lenta = v.ms > hi;
      return `<circle cx="${x(i)}" cy="${y(v.ms)}" r="${eMelhor(v) ? 6 : 3.5}" fill="${eMelhor(v) ? "var(--ok)" : lenta ? "var(--warn)" : "var(--panel)"}" stroke="${eMelhor(v) ? "var(--ok)" : lenta ? "var(--warn)" : "var(--accent)"}" stroke-width="2"><title>Volta ${v.n}: ${tVolta(v.ms)}</title></circle>
      ${eMelhor(v) ? `<text x="${x(i)}" y="${y(v.ms) - 10}" text-anchor="middle" class="melhor">${tVolta(v.ms)}</text>` : ""}
      <text x="${x(i)}" y="${H - 6}" text-anchor="middle">${v.n}</text>`;
    }).join("")}
  </svg>${lentas.length ? `<div class="graf-nota"><span class="ponto-lento"></span>Fora da escala: ${lentas.map((v) => `volta ${v.n} (${tVolta(v.ms)})`).join(", ")}</div>` : ""}</div>`;
}

/* ---------------------------------------------------------------- contadores */
let diaLeituras; // dia aberto no histórico: undefined = o mais recente, null = nenhum
let contadorSel = null; // contador escolhido no histórico: null = todos lado a lado
const nomeContador = (n) => (n === CONTADOR_BASE ? "Total" : n);
// o total do aparelho vem primeiro, depois os que se podem pôr a zero
const ordemContador = (a, b) => (b === CONTADOR_BASE) - (a === CONTADOR_BASE) || a.localeCompare(b);

/**
 * O contador foi posto a zero desde a leitura anterior? Sim se tem menos horas, ou se subiu menos do que o total do
 * aparelho (dT) e o que mostra cabe nesse tempo: 0h30, reset e mais 0h45 dá 0h45, com o total a subir 0h45.
 */
const houveReset = (v, a, dT) => v.segundos < a.segundos || (dT - (v.segundos - a.segundos) >= 60 && v.segundos <= dT + 60);

/**
 * Agrupa as leituras por momento e por dia, sempre com cada contador à parte.
 * m.vals[nome] = { segundos, metros, dS, dM, zero, igual }: dS/dM é o que andou desde a leitura anterior desse contador,
 * zero = foi posto a zero entretanto (ver houveReset), igual = o registador foi lido mas este contador não mudou (só se gravam os que mudam).
 */
function leiturasPorDia(lista, nomes) {
  const momentos = new Map();
  for (const c of [...lista].sort((a, b) => a.em.localeCompare(b.em))) {
    const chave = `${c.em}|${c.origem}`;
    if (!momentos.has(chave)) momentos.set(chave, { em: c.em, origem: c.origem, vals: {} });
    momentos.get(chave).vals[c.nome] = { segundos: c.segundos, metros: c.metros };
  }
  const dias = [], ant = {}, totalEm = {}; // totalEm[n]: total do aparelho na última leitura do contador n
  for (const m of momentos.values()) {
    const data = m.em.slice(0, 10);
    let d = dias[dias.length - 1];
    if (d?.data !== data) dias.push(d = { data, leituras: [], soma: {} });
    // só o registador lê todos os contadores ao mesmo tempo; numa leitura manual não há total com que comparar
    const total = m.origem === "manual" ? null : (m.vals[CONTADOR_BASE] || ant[CONTADOR_BASE])?.segundos ?? null;
    for (const n of nomes) {
      const v = m.vals[n], a = ant[n], dT = total != null && totalEm[n] != null ? total - totalEm[n] : 0;
      if (v || total != null) totalEm[n] = total;
      if (!v) { if (a && m.origem !== "manual") m.vals[n] = { segundos: a.segundos, metros: a.metros, igual: true }; continue; }
      if (a) {
        v.zero = n !== CONTADOR_BASE && houveReset(v, a, dT);
        v.dS = v.zero ? v.segundos : v.segundos - a.segundos;
        v.dM = v.zero ? v.metros : v.metros - a.metros;
        const s = (d.soma[n] ??= { s: 0, m: 0 });
        s.s += v.dS; s.m += v.dM;
      }
      ant[n] = v;
    }
    d.leituras.unshift(m);
  }
  return dias.reverse();
}

vistas.contadores = (el) => {
  if (!kartId) return semKart(el);
  const leit = Object.values(ultimasLeituras(E.contadores, kartId)).sort((a, b) => ordemContador(a.nome, b.nome));
  const nomes = leit.map((c) => c.nome);
  if (!nomes.includes(contadorSel)) contadorSel = null;
  const sel = contadorSel, zero = '<div class="peq zero">reset</div>';
  const dias = leiturasPorDia(doKart(E.contadores), nomes)
    .map((d) => (sel ? { ...d, leituras: d.leituras.filter((l) => l.vals[sel] && !l.vals[sel].igual) } : d))
    .filter((d) => d.leituras.length).slice(0, 200);
  if (diaLeituras === undefined || (diaLeituras && !dias.some((d) => d.data === diaLeituras))) diaLeituras = dias[0]?.data;
  const hora = (l) => `<td>${esc(l.em.slice(11, 16) || "—")}${l.origem === "manual" ? '<div class="muted peq">manual</div>' : ""}</td>`;
  const celula = (v) => `<td class="n${v?.igual ? " igual" : ""}">${v ? `<strong>${hm(v.segundos)}</strong><div class="muted peq">${km(v.metros)}</div>${v.zero ? zero : ""}` : "—"}</td>`;
  const linha = (l) => {
    if (!sel) return hora(l) + nomes.map((n) => celula(l.vals[n])).join("");
    const v = l.vals[sel];
    return `${hora(l)}<td class="n"><strong>${hm(v.segundos)}</strong>${v.zero ? zero : ""}</td><td class="n">${km(v.metros)}</td>
      <td class="n">${v.dS > 0 || v.dM > 0 ? `+${hm(v.dS)}<div class="muted peq">+${km(v.dM)} km</div>` : "—"}</td>`;
  };
  const resumo = (d) => {
    const n = d.leituras.length, s = d.soma[sel || CONTADOR_BASE] || { s: 0, m: 0 };
    return `${n} ${n === 1 ? "leitura" : "leituras"}${s.s >= 60 ? ` · +${hm(s.s)}` : ""}${s.m > 0 ? ` · +${km(s.m)} km` : ""}`;
  };
  const resets = (d) => {
    const quais = (sel ? [sel] : nomes).filter((n) => d.leituras.some((l) => l.vals[n]?.zero));
    return quais.length ? `<div class="peq zero">reset${sel ? "" : `: ${quais.map((n) => esc(nomeContador(n))).join(", ")}`}</div>` : "";
  };
  const colunas = sel ? ["Hora", "Horas", "Km", "Andou"] : ["Hora", ...nomes.map(nomeContador)];
  el.innerHTML = `
    <div class="head"><h2>Contadores</h2><span class="spacer"></span><button class="ghost" id="leituraManual">Inserir leitura manual</button></div>
    <div class="grid kpis">${leit.map((c) => `<div class="card kpi contador ${c.nome === CONTADOR_BASE ? "total" : ""} ${c.nome === sel ? "on" : ""}" data-c="${esc(c.nome)}" role="button" tabindex="0" aria-pressed="${c.nome === sel}" title="Ver o histórico deste contador">
      <h3>${esc(c.nome === CONTADOR_BASE ? "Total (System)" : c.nome)}</h3>
      <div class="v">${hm(c.segundos)}</div><div class="s">${km(c.metros)} km · ${c.origem === "manual" ? "manual" : "registador"} · ${dPT(c.em)}</div></div>`).join("")
      || '<div class="card empty">Sem leituras. Importa o ficheiro de contadores ou insere à mão.</div>'}</div>
    <div class="card" id="histLeituras"><h3>Histórico de leituras</h3>
    ${nomes.length > 1 ? `<div class="seg contadores" role="group" aria-label="Contador">${[null, ...nomes].map((n) => `<button type="button" data-c="${esc(n || "")}" class="${n === sel ? "on" : ""}" aria-pressed="${n === sel}">${esc(n ? nomeContador(n) : "Todos")}</button>`).join("")}</div>` : ""}
    <table class="leituras ${sel ? "" : "todos"}"><thead><tr>${colunas.map((c, i) => `<th${i ? ' class="n"' : ""}>${esc(c)}</th>`).join("")}</tr></thead><tbody>
    ${dias.map((d) => {
      const aberto = d.data === diaLeituras;
      return `<tr class="dia ${aberto ? "aberto" : ""}" data-dia="${esc(d.data)}"><td colspan="${colunas.length}"><span class="chev"></span><strong>${diaSemana(d.data)} ${dPT(d.data)}</strong><span class="muted"> · ${resumo(d)}</span>${resets(d)}</td></tr>`
        + d.leituras.map((l) => `<tr data-de="${esc(d.data)}" ${aberto ? "" : "hidden"}>${linha(l)}</tr>`).join("");
    }).join("")}
    </tbody></table>
    <div class="hint">${sel ? "“Andou” é a diferença para a leitura anterior deste contador; se houve reset, conta desde aí." : "Horas em cima e km em baixo. Toca num contador para ver só o histórico dele."}
      As manutenções contam a partir do <strong>Total (System)</strong>, que não se reinicia. Unidades deduzidas do ficheiro (segundos e metros): confirma com o menu Contadores do aparelho.</div></div>`;
  const escolher = (n, descer) => {
    contadorSel = n || null;
    const y = scrollY;
    vistas.contadores(el);
    scrollTo(0, y);
    if (descer) el.querySelector("#histLeituras").scrollIntoView({ behavior: "smooth", block: "nearest" });
  };
  el.querySelectorAll(".seg.contadores button").forEach((b) => (b.onclick = () => escolher(b.dataset.c)));
  el.querySelectorAll(".contador").forEach((c) => {
    c.onclick = () => escolher(c.dataset.c === contadorSel ? null : c.dataset.c, true);
    c.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); c.onclick(); } };
  });
  el.querySelectorAll(".leituras tr.dia").forEach((r) => (r.onclick = () => {
    diaLeituras = r.dataset.dia === diaLeituras ? null : r.dataset.dia;
    el.querySelectorAll(".leituras tr.dia").forEach((x) => x.classList.toggle("aberto", x.dataset.dia === diaLeituras));
    el.querySelectorAll(".leituras tr[data-de]").forEach((x) => { x.hidden = x.dataset.de !== diaLeituras; });
  }));
  $("#leituraManual").onclick = () => dialogo("Leitura manual do contador", `
    <label>Contador</label><select name="nome"><option>System</option><option>Usr 1</option><option>Usr 2</option><option>Usr 3</option><option>Usr 4</option></select>
    <div class="f2"><div><label>Horas (ex.: 185.4)</label><input name="horas" type="number" step="0.01" required></div>
    <div><label>Km</label><input name="km" type="number" step="0.1" required></div></div>`,
  (v) => gravarLeituras([{ nome: v.nome, segundos: Math.round(v.horas * 3600), metros: Math.round(v.km * 1000) }], "manual"));
};

/** Grava leituras novas (ignora as iguais à anterior) e arranca tarefas ainda sem ponto de partida. */
async function gravarLeituras(itens, origem) {
  const ant = ultimasLeituras(E.contadores, kartId);
  const em = agora();
  const ops = [];
  for (const it of itens) {
    const a = ant[it.nome];
    if (a && a.segundos === it.segundos && a.metros === it.metros) continue;
    ops.push(["gravar", "contadores", null, { kartId, em, nome: it.nome, segundos: it.segundos, metros: it.metros, origem }]);
  }
  const base = itens.find((i) => i.nome === CONTADOR_BASE);
  if (base) {
    for (const t of doKart(E.tarefas)) {
      if (t.ultSegundos == null) ops.push(["gravar", "tarefas", t.id, { ultSegundos: base.segundos, ultMetros: base.metros }]);
    }
  }
  await db.emLote(ops);
  return ops.filter((o) => o[1] === "contadores").length;
}

/* ---------------------------------------------------------------- manutenção */
// Ligação de ajuda: pelo campo guardado ou, para tarefas antigas, pelo nome no plano.
const AJUDA_POR_NOME = new Map(Object.values(PLANOS).flatMap((p) => p.tarefas).map((t) => [t.nome.toLowerCase(), t.ajuda]));
const ajudaDe = (t) => t.ajuda || AJUDA_POR_NOME.get((t.nome || "").toLowerCase()) || null;
function formTarefa(t = {}) {
  const v = (k) => esc(t[k] ?? "");
  return `<label>Nome</label><input name="nome" required value="${v("nome")}">
    <label>Componente</label><input name="componente" list="comps" value="${v("componente")}">
    <datalist id="comps"><option>Motor</option><option>Transmissão</option><option>Chassis</option><option>Travões</option><option>Pneus</option></datalist>
    <label>Intervalo (preenche um ou mais; alerta quando o primeiro for atingido)</label>
    <div class="f3"><div><input name="intervaloHoras" type="number" step="0.1" placeholder="horas" value="${v("intervaloHoras")}"></div>
      <div><input name="intervaloKm" type="number" step="1" placeholder="km" value="${v("intervaloKm")}"></div>
      <div><input name="intervaloDias" type="number" step="1" placeholder="dias" value="${v("intervaloDias")}"></div></div>
    <div class="f2"><div><label>Avisar aos (% do intervalo)</label><input name="avisoPct" type="number" value="${v("avisoPct") || 85}"></div>
      <div><label>Custo estimado (€)</label><input name="custoEst" type="number" step="0.01" value="${v("custoEst")}"></div></div>
    ${t.id ? "" : `<label>Já usado desde a última vez (se não foi feito agora)</label>
      <div class="f2"><div><input name="jaHoras" type="number" step="0.1" placeholder="horas já feitas"></div><div><input name="jaKm" type="number" step="1" placeholder="km já feitos"></div></div>`}
    <label>Notas</label><textarea name="notas" rows="2">${v("notas")}</textarea>`;
}

const valoresTarefa = (v) => ({
  nome: v.nome.trim(), componente: v.componente || null,
  intervaloHoras: num(v.intervaloHoras), intervaloKm: num(v.intervaloKm), intervaloDias: num(v.intervaloDias),
  avisoPct: num(v.avisoPct) || 85, custoEst: num(v.custoEst), notas: v.notas || null,
});

function dialogoFeito(t) {
  if (!t) return;
  dialogo(`Registar: ${t.nome}`, `
    <div class="f2"><div><label>Data</label><input name="data" type="date" value="${hoje()}" required></div>
    <div><label>Custo (€)</label><input name="custo" type="number" step="0.01" value="${t.custoEst ?? ""}"></div></div>
    <label>Notas</label><textarea name="notas" rows="2" placeholder="peças, oficina, observações"></textarea>
    <div class="hint">O contador desta tarefa volta a zero com a última leitura do registador.</div>`,
  async (v) => {
    const base = leituraBase(E.contadores, kartId);
    const seg = base?.segundos ?? null, met = base?.metros ?? null;
    await db.emLote([
      ["gravar", "tarefas", t.id, { ultSegundos: seg, ultMetros: met, ultData: v.data }],
      ["gravar", "manutencoes", null, { kartId, tarefaId: t.id, data: v.data, descricao: t.nome, segundos: seg, metros: met, custo: num(v.custo), notas: v.notas || null }],
    ]);
  });
}

vistas.manutencao = (el) => {
  if (!kartId) return semKart(el);
  const tarefas = tarefasComEstado(E.tarefas, E.contadores, kartId);
  const registo = doKart(E.manutencoes).sort((a, b) => b.data.localeCompare(a.data));
  const kart = E.karts.find((k) => k.id === kartId);
  const verif = VERIFICACOES_SESSAO[kart?.plano];
  const intervalo = (t) => [t.intervaloHoras && n1(t.intervaloHoras) + " h", t.intervaloKm && n1(t.intervaloKm) + " km", t.intervaloDias && t.intervaloDias + " dias"].filter(Boolean).join(" ou ");
  el.innerHTML = `<div class="head"><h2>Manutenção</h2><span class="spacer"></span>
      <select id="plano"><option value="">Aplicar plano…</option>
        ${Object.entries(PLANOS).map(([c, p]) => `<option value="${c}">${esc(p.nome)}</option>`).join("")}</select>
      <button class="primary" id="novaTarefa">Nova tarefa</button></div>
    ${verif ? `<div class="card"><h3>Verificar em cada sessão · <a href="ajuda-manutencao.html#sessao" target="_blank">como fazer</a></h3><div class="checklist">
      <div><strong>Antes</strong><ul>${verif.antes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>
      <div><strong>Depois</strong><ul>${verif.depois.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div></div></div>` : ""}
    <div class="card"><h3>Tarefas</h3><div class="tarefas">
    ${tarefas.map((t) => `<div class="tarefa ${t.estado}">
      <div class="estado"><span class="pill ${t.estado}">${ESTADO[t.estado]}</span></div>
      <div class="info"><div class="nome">${esc(t.nome)}</div>
        <div class="sub">${esc(t.componente || "")}${t.componente && ajudaDe(t) ? " · " : ""}${ajudaDe(t) ? `<a href="ajuda-manutencao.html#${ajudaDe(t)}" target="_blank">como fazer</a>` : ""}</div></div>
      <div class="prog"><div class="meter"><div style="width:${Math.min(t.pct, 100)}%;background:${corPct(t.pct)}"></div></div>
        <div class="sub">Fazer a cada ${intervalo(t) || "—"} · já vai em <strong>${Math.round(t.pct)} %</strong><br>Desde ${dPT(t.ultData)}: ${n1(t.usadoHoras)} h de motor (${n1(t.usadoKm)} km)${t.ultSegundos == null ? " · à espera da 1.ª leitura" : ""}</div></div>
      <div class="falta">${faltaTxt(t.falta)}</div>
      <div class="btns"><button class="ghost" data-feito="${t.id}">Feito</button><button class="link" data-editar="${t.id}">editar</button></div>
    </div>`).join("") || '<div class="empty">Sem tarefas.</div>'}
    </div></div>
    <div class="card"><h3>Histórico de manutenções</h3><div class="tbl"><table><thead><tr><th>Data</th><th>Tarefa</th><th class="n hide-m">Horas motor</th><th class="n hide-m">Km</th><th class="n">Custo</th><th class="hide-m">Notas</th><th></th></tr></thead><tbody>
    ${registo.map((l) => `<tr><td>${dPT(l.data)}</td><td>${esc(l.descricao)}</td><td class="n hide-m">${l.segundos != null ? hm(l.segundos) : ""}</td><td class="n hide-m">${l.metros != null ? km(l.metros) : ""}</td>
      <td class="n">${eur(l.custo)}</td><td class="muted hide-m">${esc(l.notas || "")}</td><td class="n"><button class="link danger" data-apagar="${l.id}">apagar</button></td></tr>`).join("")
      || '<tr><td colspan="7" class="muted">Ainda nada registado.</td></tr>'}
    </tbody></table></div></div>`;
  $("#plano").onchange = (e) => { const c = e.target.value; e.target.value = ""; if (c) aplicarPlano(c); };
  $("#novaTarefa").onclick = () => dialogo("Nova tarefa de manutenção", formTarefa(), (v) => {
    const base = leituraBase(E.contadores, kartId);
    return db.adicionar("tarefas", {
      ...valoresTarefa(v), kartId, ativa: true, ultData: hoje(),
      ultSegundos: base ? base.segundos - Math.round((num(v.jaHoras) || 0) * 3600) : null,
      ultMetros: base ? base.metros - Math.round((num(v.jaKm) || 0) * 1000) : null,
    });
  });
  el.querySelectorAll("[data-feito]").forEach((b) => (b.onclick = () => dialogoFeito(tarefas.find((t) => t.id === b.dataset.feito))));
  el.querySelectorAll("[data-editar]").forEach((b) => (b.onclick = () => {
    const t = tarefas.find((x) => x.id === b.dataset.editar);
    dialogo("Editar tarefa", formTarefa(t) + `<div class="hint"><button type="button" class="link danger" id="removerTarefa">Remover esta tarefa</button></div>`,
      (v) => db.alterar("tarefas", t.id, valoresTarefa(v)));
    $("#removerTarefa").onclick = async () => {
      if (confirm("Remover esta tarefa?")) { await db.alterar("tarefas", t.id, { ativa: false }); $("#dlg").close(); }
    };
  }));
  el.querySelectorAll("[data-apagar]").forEach((b) => (b.onclick = () => {
    if (confirm("Apagar este registo?")) db.apagar("manutencoes", b.dataset.apagar);
  }));
};

/* ---------------------------------------------------------------- custos */
vistas.custos = (el) => {
  const despesas = E.despesas.filter((d) => !kartId || !d.kartId || d.kartId === kartId).sort((a, b) => b.data.localeCompare(a.data));
  const s = resumoCustos(doKart(E.manutencoes), despesas, doKart(E.sessoes));
  const maxCat = Math.max(1, ...s.porCategoria.map((c) => c.total));
  el.innerHTML = `<div class="head"><h2>Custos</h2><span class="spacer"></span><button class="primary" id="novaDespesa">Nova despesa</button></div>
    <div class="grid kpis">
      <div class="card kpi"><h3>Total</h3><div class="v">${eur(s.total)}</div><div class="s">${s.desde ? "desde " + dPT(s.desde) : ""}</div></div>
      <div class="card kpi"><h3>Manutenção</h3><div class="v">${eur(s.manutencao)}</div><div class="s">registada no separador Manutenção</div></div>
      <div class="card kpi"><h3>Outras despesas</h3><div class="v">${eur(s.outras)}</div></div>
      <div class="card kpi"><h3>Custo por hora de pista</h3><div class="v">${eur(s.porHora)}</div><div class="s">${s.horasPista} h em sessões gravadas</div></div>
    </div>
    <div class="grid">
      <div class="card"><h3>Por categoria</h3>${s.porCategoria.map((c) => `<div style="margin:6px 0"><div class="row"><span>${esc(c.chave)}</span><span class="spacer"></span><strong>${eur(c.total)}</strong></div>
        <div class="meter"><div style="width:${(c.total / maxCat) * 100}%;background:var(--accent)"></div></div></div>`).join("") || '<div class="muted">—</div>'}</div>
      <div class="card"><h3>Por mês</h3><table>${s.porMes.map((m) => `<tr><td>${esc(m.chave)}</td><td class="n">${eur(m.total)}</td></tr>`).join("") || '<tr><td class="muted">—</td></tr>'}</table></div>
    </div>
    <div class="card"><h3>Despesas</h3><div class="tbl"><table><thead><tr><th>Data</th><th class="hide-m">Categoria</th><th>Descrição</th><th class="n">Valor</th><th></th></tr></thead><tbody>
    ${despesas.map((d) => `<tr><td>${dPT(d.data)}</td><td class="hide-m">${esc(d.categoria)}</td><td>${esc(d.descricao)}<span class="show-m muted"> · ${esc(d.categoria)}</span>${d.notas ? `<br><span class="muted">${esc(d.notas)}</span>` : ""}</td>
      <td class="n">${eur(d.valor)}</td><td class="n"><button class="link danger" data-apagar="${d.id}">apagar</button></td></tr>`).join("")
      || '<tr><td colspan="5" class="muted">Ainda sem despesas.</td></tr>'}</tbody></table></div></div>`;
  $("#novaDespesa").onclick = () => dialogo("Nova despesa", `
    <div class="f2"><div><label>Data</label><input name="data" type="date" value="${hoje()}" required></div>
    <div><label>Valor (€)</label><input name="valor" type="number" step="0.01" required></div></div>
    <label>Categoria</label><select name="categoria">${CATEGORIAS.map((c) => `<option>${c}</option>`).join("")}</select>
    <label>Descrição</label><input name="descricao"><label>Notas</label><textarea name="notas" rows="2"></textarea>
    ${kartId ? `<label class="row" style="margin-top:12px"><input type="checkbox" name="doKart" checked style="width:auto"> Só deste kart</label>` : ""}`,
  (v) => db.adicionar("despesas", { data: v.data, valor: num(v.valor), categoria: v.categoria, descricao: v.descricao || "", notas: v.notas || null, kartId: v.doKart ? kartId : null }));
  el.querySelectorAll("[data-apagar]").forEach((b) => (b.onclick = () => {
    if (confirm("Apagar esta despesa?")) db.apagar("despesas", b.dataset.apagar);
  }));
};

/* ---------------------------------------------------------------- conta */
vistas.conta = (el) => {
  const u = db.auth.currentUser;
  const k = E.karts.find((x) => x.id === kartId);
  el.innerHTML = `<div class="head"><h2>Conta</h2></div>
    <div class="grid">
      <div class="card"><h3>Sessão</h3><p>${esc(u.displayName || "")}<br><span class="muted">${esc(u.email || "")}</span></p>
        <button class="ghost" id="sair">Terminar sessão</button></div>
      <div class="card"><h3>Kart atual</h3>${k ? `<p><strong>${esc(k.nome)}</strong><br><span class="muted">${esc([k.chassis, k.motor].filter(Boolean).join(" · "))}</span></p>
        <div class="row"><button class="ghost" id="editarKart">Editar</button><button class="link danger" id="apagarKart">Apagar kart e os seus dados</button></div>` : '<p class="muted">Nenhum.</p>'}</div>
      <div class="card"><h3>Os teus dados</h3><p class="muted">Exporta tudo num ficheiro JSON, ou apaga todos os dados guardados (a conta de login mantém-se).</p>
        <div class="row"><button class="ghost" id="irDados2">Limpar dados</button><button class="ghost" id="exportar">Exportar JSON</button><button class="link danger" id="apagarTudo">Apagar todos os dados</button></div></div>
      ${db.gereSetores() ? `<div class="card"><h3>Setores das pistas</h3><p class="muted">Analisa um ficheiro .ztracks e guarda, para todas as contas, só onde acaba cada setor. Os nomes e os traçados não são guardados.</p>
        <button class="ghost" id="importarPistas">Analisar ficheiro .ztracks</button></div>` : ""}
      <div class="card"><h3>App Android</h3><p class="muted" id="versaoApp">Descarrega as sessões diretamente do registador, por WiFi.</p>
        <a class="btn ghost" href="app.html">${nativo.disponivel() ? "Ver versões" : "Instalar no telemóvel"}</a></div>
    </div>
    <p class="muted"><a href="ajuda.html">Ajuda</a> · <a href="privacidade.html">Privacidade</a></p>`;
  $("#sair").onclick = () => db.sair();
  if (nativo.disponivel()) ultimaVersao().then((v) => {
    const minha = versaoInstalada(), p = $("#versaoApp");
    if (p && v) p.textContent = v.numero > minha ? `Há uma versão nova: ${v.nome}.` : `Tens a versão mais recente (${v.nome}).`;
  });
  if ($("#importarPistas")) $("#importarPistas").onclick = () => $("#ficheiroPistas").click();
  $("#irDados2").onclick = () => mostrar("dados");
  if (k) {
    $("#editarKart").onclick = () => dialogoKart(k);
    $("#apagarKart").onclick = async () => {
      const n = E.sessoes.filter((s) => s.kartId === k.id).length;
      if (!confirm(`Apagar o kart "${k.nome}" com ${n} sessões, contadores, tarefas e manutenções? Não dá para desfazer.`)) return;
      const ops = [];
      for (const c of ["sessoes", "contadores", "tarefas", "manutencoes", "despesas"]) {
        for (const d of E[c]) if (d.kartId === k.id) ops.push(["apagar", c, d.id]);
      }
      ops.push(["apagar", "karts", k.id]);
      await db.emLote(ops);
    };
  }
  $("#exportar").onclick = () => {
    if (nativo.disponivel()) return nativo.enviar("exportar", { nome: `kart-garagem-${hoje()}.json`, texto: JSON.stringify(E, null, 1) });
    const blob = new Blob([JSON.stringify(E, null, 1)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `kart-garagem-${hoje()}.json` });
    a.click();
    URL.revokeObjectURL(a.href);
  };
  $("#apagarTudo").onclick = async () => {
    if (prompt('Isto apaga TODOS os teus karts, sessões, contadores, manutenções e despesas. Escreve "APAGAR" para confirmar.') !== "APAGAR") return;
    await db.apagarTudo();
    for (const c of Object.keys(localStorage)) if (c.startsWith("nativoTratadas_")) localStorage.removeItem(c);
  };
};

/* ---------------------------------------------------------------- limpar dados */
/** Tempo do meio em cada pista, a partir de pares [pista, ms]. */
function medianaPorPista(pares) {
  const por = {};
  for (const [p, ms] of pares) (por[p] ||= []).push(ms);
  return Object.fromEntries(Object.entries(por).map(([p, l]) => [p, mediana(l)]));
}
const mediana = (l) => { const v = [...l].sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };

/** Dados que parecem impossíveis face ao normal registado neste kart. */
function sugestoesLimpeza() {
  if (!kartId || !E) return [];
  const ss = doKart(E.sessoes), out = [];
  // Voltas completas muito mais rápidas do que o normal na pista (voltas cortadas ou mal medidas).
  for (const pista of new Set(ss.map((s) => s.pista))) {
    const daPista = ss.filter((s) => s.pista === pista);
    const tempos = daPista.flatMap((s) => (s.voltas || []).filter((v) => v.tipo === "completa").map((v) => v.ms));
    const med = mediana(tempos);
    if (!med || tempos.length < 10) continue;
    for (const s of daPista) if (!(s.voltas || []).length && s.melhorMs && s.melhorMs < med * 0.8) out.push({ tipo: "campo", campo: "melhor", s,
      texto: `Melhor volta de ${tVolta(s.melhorMs)} em ${pista || "pista sem nome"} (${diaSemana(s.data)} ${dPT(s.data)} ${(s.hora || "").slice(0, 5)})`,
      porque: `${Math.round((1 - s.melhorMs / med) * 100)} % mais rápida do que o normal (${tVolta(med)}); esta sessão não tem as voltas em detalhe`, botao: "Ignorar este tempo" });
    for (const s of daPista) for (const v of s.voltas || []) {
      if (v.tipo === "completa" && v.ms < med * 0.8) out.push({ tipo: "volta", s, n: v.n,
        texto: `Volta ${v.n} de ${tVolta(v.ms)} em ${pista || "pista sem nome"} (${diaSemana(s.data)} ${dPT(s.data)} ${(s.hora || "").slice(0, 5)})`,
        porque: `${Math.round((1 - v.ms / med) * 100)} % mais rápida do que o normal (${tVolta(med)})` });
    }
    const vels = daPista.map((s) => s.velMax).filter(Boolean), mv = mediana(vels);
    if (mv && vels.length >= 5) for (const s of daPista) if (s.velMax > mv * 1.25) out.push({ tipo: "campo", campo: "velMax", s,
      texto: `Velocidade máxima de ${s.velMax} km/h (${diaSemana(s.data)} ${dPT(s.data)} ${(s.hora || "").slice(0, 5)})`,
      porque: `o normal nesta pista é ${Math.round(mv)} km/h; deve ser um pico do GPS`, botao: "Ignorar este valor" });
  }
  // Datas impossíveis: no futuro ou anos antes de todas as outras (relógio do aparelho desacertado).
  const datas = ss.map((s) => s.data).filter(Boolean), medData = mediana(datas.map((d) => +new Date(d)));
  for (const s of ss) {
    const t = +new Date(s.data);
    if (s.data > hoje() || (medData && Math.abs(t - medData) > 3 * 365 * 864e5))
      out.push({ tipo: "sessao", s, texto: `Sessão com data ${dPT(s.data)} ${(s.hora || "").slice(0, 5)} (${s.nVoltas} voltas, ${esc(s.ficheiro || "")})`,
        porque: s.data > hoje() ? "a data está no futuro" : "a data está anos longe das outras sessões" });
  }
  for (const s of ss) if ((s.nVoltas || 0) < MIN_VOLTAS && !out.some((o) => o.s === s))
    out.push({ tipo: "sessao", s, texto: `Sessão de ${dPT(s.data)} ${(s.hora || "").slice(0, 5)} com ${s.nVoltas || 0} voltas`, porque: "só saída e entrada da box" });
  return out;
}

async function removerVoltas(lista) {
  const porSessao = new Map();
  for (const [s, n] of lista) porSessao.set(s, [...(porSessao.get(s) || s.voltasRemovidas || []), n]);
  await db.emLote([...porSessao].map(([s, ns]) => ["gravar", "sessoes", s.id, { voltasRemovidas: [...new Set(ns)].sort((a, b) => a - b) }]));
}
async function reporVolta(s, n) {
  await db.gravar("sessoes", s.id, { voltasRemovidas: (s.voltasRemovidas || []).filter((x) => x !== n) });
}
/** Apaga sessões (e a telemetria) e regista o ficheiro para não voltar ao reimportar. */
async function apagarSessoes(lista) {
  const k = E.karts.find((x) => x.id === kartId);
  const ops = lista.flatMap((s) => [["apagar", "sessoes", s.id], ["apagar", "telemetria", s.id]]);
  const ficheiros = lista.map((s) => s.ficheiro).filter(Boolean);
  if (k && ficheiros.length) ops.push(["gravar", "karts", k.id, { ficheirosApagados: [...new Set([...(k.ficheirosApagados || []), ...ficheiros])] }]);
  await db.emLote(ops);
}

let abertaDados = null; // sessão aberta na lista de "Limpar dados" para escolher voltas
vistas.dados = (el) => {
  if (!kartId) return semKart(el);
  const k = E.karts.find((x) => x.id === kartId);
  const sug = sugestoesLimpeza();
  const ss = doKart(E.sessoes).sort((a, b) => (b.data || "").localeCompare(a.data || "") || (b.hora || "").localeCompare(a.hora || ""));
  const removidas = ss.flatMap((s) => (s.voltas || []).filter((v) => v.tipo === "removida").map((v) => ({ s, v })));
  const quando = (s) => `${diaSemana(s.data)} ${dPT(s.data)} ${(s.hora || "").slice(0, 5)}`;
  const ignorados = ss.flatMap((s) => (s.ignorar || []).filter((c) => (c === "velMax" ? s.velMaxOriginal : s.melhorOriginal) != null).map((c) => ({ s, c })));
  el.innerHTML = `<div class="head"><h2>Limpar dados</h2><span class="spacer"></span><button class="ghost" id="voltarSess">Voltar às sessões</button></div>
    <div class="card"><h3>Sugestões</h3>
      ${sug.length ? `<p class="muted" style="margin-top:0">Dados que parecem impossíveis face ao normal registado neste kart. Revê antes de remover.</p>
      <div class="sug">${sug.map((o, i) => `<div class="sug-item"><div><div>${esc(o.texto)}</div><div class="muted" style="font-size:13px">${esc(o.porque)}</div></div>
        <button class="ghost" data-sug="${i}">${o.botao || (o.tipo === "volta" ? "Remover volta" : "Apagar sessão")}</button></div>`).join("")}</div>
      ${sug.length > 1 ? '<div class="row" style="margin-top:10px"><button class="link danger" id="sugTodas">Aplicar todas as sugestões</button></div>' : ""}`
      : '<p class="muted" style="margin:0">Nada de estranho: não encontrei voltas nem sessões impossíveis.</p>'}
    </div>
    ${ignorados.length ? `<div class="card"><h3>Valores ignorados</h3><div class="sug">${ignorados.map(({ s, c }, i) => `<div class="sug-item"><div>${c === "velMax" ? `Velocidade máxima ${s.velMaxOriginal} km/h` : `Melhor volta ${tVolta(s.melhorOriginal)}`} · ${esc(s.pista || "")} · ${quando(s)}</div>
      <button class="ghost" data-desig="${i}">Repor</button></div>`).join("")}</div></div>` : ""}
    ${removidas.length ? `<div class="card"><h3>Voltas removidas</h3><div class="sug">${removidas.map(({ s, v }, i) => `<div class="sug-item"><div>Volta ${v.n} · ${tVolta(v.ms)} · ${esc(s.pista || "")} · ${quando(s)}</div>
      <button class="ghost" data-repor-i="${i}">Repor</button></div>`).join("")}</div></div>` : ""}
    <div class="card"><h3>Sessões</h3>
      <p class="muted" style="margin-top:0">Escolhe sessões inteiras para apagar (a telemetria vai junto e não voltam ao reimportar), ou carrega em "voltas" para tirar só algumas voltas das contas.</p>
      <div class="tbl scroll" style="max-height:420px"><table><thead><tr><th style="width:32px"><input type="checkbox" id="selTodas" style="width:auto" aria-label="Escolher todas"></th><th>Dia</th><th class="hide-m">Pista</th><th class="n">Voltas</th><th class="n">Melhor</th><th></th></tr></thead><tbody>
      ${ss.map((s) => `<tr><td><input type="checkbox" data-sel="${s.id}" style="width:auto" aria-label="Escolher sessão"></td><td>${quando(s)}</td><td class="hide-m">${esc(s.pista || "")}</td><td class="n">${s.nVoltas || 0}</td><td class="n">${tVolta(s.melhorMs)}</td>
        <td class="n">${(s.voltas || []).length ? `<button class="link" data-abrir="${s.id}">${abertaDados === s.id ? "fechar" : "voltas"}</button>` : ""}</td></tr>
        ${abertaDados === s.id ? `<tr class="sub-voltas"><td colspan="6"><div class="lista-voltas">${s.voltas.map((v) => `<label class="volta-chk ${v.tipo === "removida" ? "fora" : ""}">
          <input type="checkbox" data-volta="${v.n}" ${v.tipo === "removida" ? "disabled" : ""}><span class="vc"><small>Volta ${v.n}${(() => { const t = v.tipo === "removida" ? "removida" : v.tipo === "saida" ? "entrada" : v.tipo === "entrada" ? "saída" : s.melhorVolta === v.n ? "melhor" : ""; return t ? " · " + t : ""; })()}</small><strong>${tVolta(v.ms)}</strong></span></label>`).join("")}</div>
          <div class="row" style="margin-top:8px"><button class="ghost" id="removerVoltasSel" disabled>Remover voltas escolhidas</button></div></td></tr>` : ""}`).join("")}
      </tbody></table></div>
      <div class="row" style="margin-top:10px"><button class="primary danger-bg" id="apagarSel" disabled>Apagar selecionadas</button></div>
    </div>
    ${k?.ficheirosApagados?.length ? `<div class="card"><h3>Ficheiros ignorados ao importar</h3><p class="muted" style="margin-top:0">${k.ficheirosApagados.length} sessões apagadas por ti não voltam ao reimportar: ${esc(k.ficheirosApagados.slice(0, 12).join(", "))}${k.ficheirosApagados.length > 12 ? "…" : ""}</p>
      <button class="link" id="limparIgnorados">Voltar a aceitar estes ficheiros</button></div>` : ""}`;
  $("#voltarSess").onclick = () => mostrar("sessoes");
  const aplicar = async (lista) => {
    const voltas = lista.filter((o) => o.tipo === "volta").map((o) => [o.s, o.n]);
    const sess = [...new Set(lista.filter((o) => o.tipo === "sessao").map((o) => o.s))];
    const campos = new Map();
    for (const o of lista.filter((o) => o.tipo === "campo" && !sess.includes(o.s))) campos.set(o.s, [...(campos.get(o.s) || o.s.ignorar || []), o.campo]);
    if (campos.size) await db.emLote([...campos].map(([s, c]) => ["gravar", "sessoes", s.id, { ignorar: [...new Set(c)] }]));
    if (voltas.length) await removerVoltas(voltas.filter(([s]) => !sess.includes(s)));
    if (sess.length) await apagarSessoes(sess);
  };
  el.querySelectorAll("[data-sug]").forEach((b) => (b.onclick = async () => {
    const o = sug[Number(b.dataset.sug)];
    if (o.tipo === "sessao" && !confirm(`Apagar esta sessão? ${o.texto}`)) return;
    b.disabled = true; await aplicar([o]);
  }));
  if ($("#sugTodas")) $("#sugTodas").onclick = async () => {
    const nv = sug.filter((o) => o.tipo === "volta").length, nc = sug.filter((o) => o.tipo === "campo").length, ns = sug.length - nv - nc;
    if (!confirm([nv && `remover ${nv} voltas`, nc && `ignorar ${nc} valores`, ns && `apagar ${ns} sessões`].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase()) + "?")) return;
    await aplicar(sug);
  };
  el.querySelectorAll("[data-desig]").forEach((b) => (b.onclick = () => { const { s, c } = ignorados[Number(b.dataset.desig)]; db.gravar("sessoes", s.id, { ignorar: s.ignorar.filter((x) => x !== c) }); }));
  el.querySelectorAll("[data-repor-i]").forEach((b) => (b.onclick = () => { const { s, v } = removidas[Number(b.dataset.reporI)]; reporVolta(s, v.n); }));
  const caixas = [...el.querySelectorAll("[data-sel]")], botao = $("#apagarSel");
  const atual = () => { const n = caixas.filter((c) => c.checked).length; botao.disabled = !n; botao.textContent = n ? `Apagar ${n} ${n === 1 ? "sessão" : "sessões"}` : "Apagar selecionadas"; };
  caixas.forEach((c) => (c.onchange = atual));
  $("#selTodas").onchange = (e) => { caixas.forEach((c) => (c.checked = e.target.checked)); atual(); };
  botao.onclick = async () => {
    const lista = caixas.filter((c) => c.checked).map((c) => ss.find((s) => s.id === c.dataset.sel));
    if (!confirm(`Apagar ${lista.length} ${lista.length === 1 ? "sessão" : "sessões"} e a telemetria? Não dá para desfazer (mas podes voltar a importar se aceitares os ficheiros outra vez).`)) return;
    await apagarSessoes(lista);
  };
  el.querySelectorAll("[data-abrir]").forEach((b) => (b.onclick = () => { abertaDados = abertaDados === b.dataset.abrir ? null : b.dataset.abrir; desenhar(); }));
  const sAberta = ss.find((s) => s.id === abertaDados), btnV = $("#removerVoltasSel");
  if (sAberta && btnV) {
    const chks = [...el.querySelectorAll("[data-volta]")];
    chks.forEach((c) => (c.onchange = () => { const n = chks.filter((x) => x.checked).length; btnV.disabled = !n; btnV.textContent = n ? `Remover ${n} ${n === 1 ? "volta" : "voltas"}` : "Remover voltas escolhidas"; }));
    btnV.onclick = () => removerVoltas(chks.filter((c) => c.checked).map((c) => [sAberta, Number(c.dataset.volta)]));
  }
  if ($("#limparIgnorados")) $("#limparIgnorados").onclick = () => { guardar(chaveTratadas(), "[]"); db.gravar("karts", k.id, { ficheirosApagados: [] }); };
};

/* ---------------------------------------------------------------- importar */
$("#importar").onclick = () => {
  if (!E) return;
  if (!kartId) return dialogoKart();
  if (nativo.disponivel()) return dialogoRegistador();
  $("#ficheiros").click();
};
$("#importarPasta").onclick = () => { if (E && kartId) $("#pasta").click(); };
$("#ficheiros").onchange = (e) => importar([...e.target.files], e.target);
$("#ficheiroPistas").onchange = (e) => { const f = e.target.files[0]; if (f) importarPistas(f).finally(() => (e.target.value = "")); };
$("#pasta").onchange = (e) => importar([...e.target.files], e.target);

/* App Android: do registador para o telemóvel e daí para a conta (a mesma do site). */
let aDescarregar = false;
const chaveTratadas = () => "nativoTratadas_" + kartId; // sessões já vistas neste kart (inclui as curtas, que não se guardam)
const tratadas = () => { try { return JSON.parse(guardado(chaveTratadas(), "[]")); } catch { return []; } };

function dialogoRegistador() {
  const dlg = $("#dlg"), f = $("#dlgForm"), k = E.karts.find((x) => x.id === kartId), faltam = doKart(E.sessoes).filter(soResumo).length;
  f.innerHTML = `<h2>Descarregar do registador</h2>
    <p>Liga o registador e ativa o WiFi dele. O telemóvel pede para escolheres a rede; as sessões novas vão para <strong>${esc(k?.nome || "")}</strong>.</p>
    ${faltam ? `<p>Vai também buscar as voltas ${faltam === 1 ? "de 1 sessão que ficou" : `de ${faltam} sessões que ficaram`} a meio.</p>` : ""}
    <p class="muted">Só lê: não apaga nem altera nada no aparelho. Deixa a app aberta até acabar.</p>
    <div class="actions" style="flex-wrap:wrap"><button value="ficheiros" class="ghost">Escolher ficheiros…</button><button value="cancel" class="ghost">Cancelar</button><button value="ok" class="primary">Descarregar</button></div>`;
  f.onsubmit = (ev) => {
    if (ev.submitter?.value === "ok") descarregarRegistador();
    else if (ev.submitter?.value === "ficheiros") $("#ficheiros").click();
  };
  dlg.showModal();
}

async function descarregarRegistador() {
  if (aDescarregar) return;
  aDescarregar = true;
  const painel = $("#progresso"), txt = $("#progressoTxt"), barra = $("#progressoBarra"), parar = $("#progressoParar");
  guardar("nativoKart", kartId);
  painel.hidden = parar.hidden = false;
  barra.style.width = "0";
  parar.onclick = () => nativo.enviar("cancelar");
  // Não volta a descarregar o que a conta já tem completo, o que foi apagado aqui, nem o que já foi visto.
  const feitas = doKart(E.sessoes).filter((s) => (s.telemVer || 0) >= TELEM_VER && !porCompletar(s)).map((s) => s.ficheiro || s.id.slice(kartId.length + 1));
  const apagadas = E.karts.find((k) => k.id === kartId)?.ficheirosApagados || [];
  // "Já vista" só serve para as que não estão na conta (curtas); as que estão pedem-se até ficarem completas.
  const naConta = new Set(doKart(E.sessoes).map((s) => s.ficheiro));
  const vistas = tratadas().filter((id) => !naConta.has(id));
  let fim = null, erro = "";
  try {
    fim = await nativo.pedir("descarregar", { minVoltas: MIN_VOLTAS, saltar: [...new Set([...feitas, ...apagadas, ...vistas])] }, "fim", (m) => {
      txt.textContent = m.texto;
      barra.style.width = m.total ? `${(100 * m.feito) / m.total}%` : "0";
    });
  } catch (e) {
    erro = e.message;
    txt.textContent = erro;
    setTimeout(() => { if (!aDescarregar) painel.hidden = true; }, 10000);
  } finally { parar.hidden = true; aDescarregar = false; }
  if (fim) {
    const serie = fim.serie ? String(fim.serie) : null;
    const outro = serie && E.karts.find((k) => k.id !== kartId && k.registador?.serie === serie);
    const meu = E.karts.find((k) => k.id === kartId);
    // Cada registador fica ligado ao kart onde se descarregou: evita misturar sessões de karts diferentes.
    if (outro && confirm(`Este registador (n.º ${serie}) costuma estar no kart "${outro.nome}".\n\nOK: guardar em "${outro.nome}"\nCancelar: guardar em "${meu.nome}"`)) {
      kartId = outro.id; guardar("kart", kartId); guardar("nativoKart", kartId); desenhar();
    }
    guardar("nativoInfo", JSON.stringify({ kartId, serie, noAparelho: fim.noAparelho, em: agora() }));
  }
  // Mesmo que a ligação tenha caído a meio, o que já veio segue para a conta.
  const novas = await enviarGuardados();
  if (erro) {
    const n = novas?.novas.filter((s) => s.temDados).length; // as que só trazem o resumo ainda não contam
    if (novas) txt.textContent = `${/[.!?…]$/.test(erro) ? erro : erro + "."} ${n ? `Guardei na conta ${n === 1 ? "a sessão que já tinha vindo" : `as ${n} sessões que já tinham vindo`}.` : "Não chegou nenhuma sessão nova completa."} Volta a descarregar para trazer o resto.`;
    return;
  }
  if (novas) resumoDescarga(novas);
}

/** O que há de novo depois de descarregar: sessões, recordes e manutenção. */
function resumoDescarga({ novas, antes }) {
  const dlg = $("#dlg"), f = $("#dlgForm");
  if (dlg.open) return;
  const alertas = tarefasComEstado(E.tarefas, E.contadores, kartId).filter((t) => t.estado !== "ok");
  // Pelo que havia antes mais o que chegou agora: a conta pode ainda não ter devolvido as gravações.
  const faltam = [...new Map([...antes, ...novas].map((s) => [s.ficheiro, s])).values()].filter(soResumo).length;
  // A versão já na conta tem o nome da pista resolvido.
  const linhas = novas.map((s) => { const c = E.sessoes.find((x) => x.id === `${kartId}_${s.ficheiro}`); return c ? { ...s, pista: c.pista } : s; }).sort((a, b) => `${b.data} ${b.hora}`.localeCompare(`${a.data} ${a.hora}`));
  const recorde = (s) => {
    const outros = [...antes, ...linhas].filter((x) => x.pista === s.pista && x.ficheiro !== s.ficheiro && x.melhorMs > 30000).map((x) => x.melhorMs).sort((a, b) => a - b);
    const med = outros[Math.floor(outros.length / 2)]; // voltas cortadas (muito abaixo do normal) não contam
    return outros.length > 0 && s.melhorMs > med * 0.8 && outros.every((x) => x < med * 0.8 || s.melhorMs < x);
  };
  f.innerHTML = `<h2>${linhas.length ? `${linhas.length} ${linhas.length === 1 ? "sessão nova" : "sessões novas"}` : "Tudo em dia"}</h2>
    ${linhas.length ? `<table>${linhas.slice(0, 10).map((s) => `<tr class="click" data-nova="${esc(`${kartId}_${s.ficheiro}`)}"><td>${dPT(s.data)} ${esc((s.hora || "").slice(0, 5))}<br><span class="muted">${esc(s.pista || "—")} · ${s.nVoltas} voltas</span></td>
      <td class="n"><strong class="${recorde(s) ? "best" : ""}">${tVolta(s.melhorMs)}</strong>${recorde(s) ? '<br><span class="muted">recorde na pista</span>' : ""}</td></tr>`).join("")}</table>
      ${linhas.length > 10 ? `<p class="muted">E mais ${linhas.length - 10}.</p>` : ""}` : "<p>O registador não tem sessões que ainda não estejam na tua conta.</p>"}
    ${faltam ? `<p>Ainda ${faltam === 1 ? "faltam as voltas de 1 sessão" : `faltam as voltas de ${faltam} sessões`}. A próxima descarga volta a pedi-${faltam === 1 ? "la" : "las"}.</p>` : ""}
    ${alertas.length ? `<div class="alert ${alertas.some((t) => t.estado === "vencida") ? "vencida" : alertas[0].estado}"><div class="txt"><strong>Manutenção</strong><br><span class="muted">${alertas.slice(0, 3).map((t) => `${esc(t.nome)}: ${faltaTxt(t.falta)}`).join("<br>")}${alertas.length > 3 ? `<br>e mais ${alertas.length - 3}` : ""}</span></div></div>` : ""}
    <div class="actions">${alertas.length ? '<button value="manut" class="ghost">Ver manutenção</button>' : ""}<button value="cancel" class="primary">Fechar</button></div>`;
  f.onsubmit = (ev) => { if (ev.submitter?.value === "manut") mostrar("manutencao"); };
  f.querySelectorAll("[data-nova]").forEach((r) => (r.onclick = () => { dlg.close(); sessaoSel = r.dataset.nova; mostrar("sessoes"); }));
  dlg.showModal();
}

/** Importa para a conta o que está guardado no telemóvel. Só apaga a cópia do telemóvel depois de gravado. */
async function enviarGuardados() {
  if (aDescarregar) return;
  aDescarregar = true;
  try {
    const nomes = await nativo.guardados(), destino = guardado("nativoKart", "");
    if (!nomes.length || !E.karts.some((k) => k.id === destino)) return;
    const painel = $("#progresso"), txt = $("#progressoTxt");
    painel.hidden = false;
    txt.textContent = "À espera da internet…";
    if (db !== local && !(await nativo.haInternet())) {
      txt.textContent = "Sem internet: ficou guardado no telemóvel. Se ainda estás no WiFi do registador, desliga-te dele; segue para a tua conta assim que houver rede.";
      return;
    }
    if (kartId !== destino) { kartId = destino; guardar("kart", kartId); desenhar(); }
    const lidos = [];
    for (const [i, n] of nomes.entries()) { txt.textContent = `A preparar ${i + 1}/${nomes.length}…`; lidos.push(await nativo.lerFicheiro(n)); }
    const antes = E.sessoes.filter((s) => s.kartId === destino);
    const r = await importar(lidos);
    if (!r) return;
    let info = null;
    try { info = JSON.parse(guardado("nativoInfo", "null")); } catch {}
    if (info?.kartId === destino) {
      await db.gravar("karts", destino, { registador: { serie: info.serie ?? null, noAparelho: info.noAparelho ?? null, em: info.em } });
      guardar("nativoInfo", "null");
    }
    const ids = nomes.map((n) => n.match(/^(a_\d+)\.(xrz|hrz)$/i)?.[1]).filter((id) => id && !r.falhadas.has(id));
    guardar(chaveTratadas(), JSON.stringify([...new Set([...tratadas(), ...ids])]));
    nativo.enviar("limpar", { nomes });
    return { novas: r.novas, antes };
  } finally { aDescarregar = false; }
}

/** Analisa um ficheiro .ztracks e guarda os setores para todas as contas (só quem gere o site). */
async function importarPistas(ficheiro) {
  if (!db.gereSetores()) return alert("Não precisas de importar pistas: o site já trata dos setores.");
  const painel = $("#progresso"), txt = $("#progressoTxt"), barra = $("#progressoBarra");
  const passo = (o) => (i, n) => { txt.textContent = `${o}: ${i}/${n}`; barra.style.width = `${(100 * i) / n}%`; };
  painel.hidden = false; txt.textContent = "A abrir o ficheiro das pistas…"; barra.style.width = "0";
  try {
    const r = await analisarPistas(new Uint8Array(await ficheiro.arrayBuffer()), passo("A analisar pistas"));
    if (!r.pistas) throw new Error("o ficheiro não tem pistas que se consigam analisar");
    await db.guardarSetores([...r.quadros], passo("A guardar setores"));
    setoresZona.clear();
    txt.textContent = `Feito: setores de ${r.pistas} pistas guardados para todas as contas.`;
    barra.style.width = "100%";
    desenhar();
  } catch (e) { console.error(e); txt.textContent = "Erro ao analisar as pistas: " + e.message; }
  setTimeout(() => (painel.hidden = true), 8000);
}

async function importar(ficheiros, input) {
  let correuBem = null; // no fim, as sessões que não existiam e os ficheiros que não se conseguiram ler
  const novas = [];
  if (input) input.value = "";
  ficheiros = ficheiros.filter((f) => /\.(xrz|hrz|xri|csv)$|_odo_\.bin$/i.test(f.name));
  if (!ficheiros.length) return alert("Não encontrei ficheiros do registador (.xrz, .hrz, .xri, summary1.csv, _odo_.bin).");
  const painel = $("#progresso"), txt = $("#progressoTxt"), barra = $("#progressoBarra");
  painel.hidden = false;
  try {
    const r = await importarFicheiros(ficheiros, (i, n, nome) => {
      txt.textContent = `A ler ${i}/${n}: ${nome}`;
      barra.style.width = `${(100 * i) / n}%`;
    });
    const existentes = new Map(doKart(E.sessoes).map((s) => [s.id, s]));
    const ops = [], telem = [];
    // Sessões com 1 ou 2 voltas (só saída/entrada da box) não interessam: descartam-se.
    const curtas = doKart(E.sessoes).filter((s) => (s.nVoltas || 0) < MIN_VOLTAS);
    for (const s of curtas) ops.push(["apagar", "sessoes", s.id], ["apagar", "telemetria", s.id]);
    const apagados = new Set(E.karts.find((k) => k.id === kartId)?.ficheirosApagados || []);
    for (const s of r.sessoes) {
      if ((s.nVoltas || 0) < MIN_VOLTAS || apagados.has(s.id)) continue;
      const id = `${kartId}_${s.id}`;
      const ant = existentes.get(id);
      const tel = r.telemetria?.[s.id];
      const cortado = r.cortadas[s.id] || 0;
      const melhorou = r.lidas.has(s.id) && ant?.cortado && !ant.cortadoFinal;
      if (ant && !melhorou && (ant.temDados || !s.temDados) && (ant.latPista != null || s.latPista == null) && ((ant.telemVer || 0) >= TELEM_VER || !r.lidas.has(s.id))) continue;
      const extra = {};
      if (!ant || (soResumo(ant) && r.lidas.has(s.id))) novas.push({ ...s, ficheiro: s.id });
      if (r.lidas.has(s.id)) Object.assign(extra, { telemVer: TELEM_VER, cortado, cortadoFinal: cortado > 0 && ant?.cortado === cortado });
      if (tel) {
        const { resumo, ...doc } = tel;
        telem.push([id, doc]);
        Object.assign(extra, { temTelemetria: true, tempAparelho: resumo.tempAparelho ?? undefined, bateriaV: resumo.bateriaV ?? undefined,
          sensoresTemp: resumo.sensoresTemp.length ? resumo.sensoresTemp : undefined,
          voltas: (s.voltas || []).map((v) => ({ ...v, ...(resumo.porVolta[v.n] || {}) })) });
      } else if (ant?.temTelemetria) extra.temTelemetria = true;
      ops.push(["gravar", "sessoes", id, { ...s, id: undefined, ficheiro: s.id, kartId, importadoEm: agora(), ...extra }]);
    }
    const nNovas = ops.length - 2 * curtas.length;
    // A telemetria (~100 KB por sessão) vai uma a uma, antes da sessão que a anuncia.
    for (const [i, [id, tel]] of telem.entries()) {
      txt.textContent = `A guardar telemetria ${i + 1}/${telem.length}…`;
      barra.style.width = `${(100 * (i + 1)) / telem.length}%`;
      await db.gravar("telemetria", id, { ...tel, kartId });
    }
    txt.textContent = `A guardar ${nNovas} sessões…`;
    await db.emLote(ops);
    const nCont = r.contadores ? await gravarLeituras(r.contadores, "registador") : 0;
    txt.textContent = `Feito: ${nNovas} sessões novas ou atualizadas, ${nCont} leituras de contadores novas`
      + (curtas.length ? `, ${curtas.length} sessões curtas removidas.` : ".");
    correuBem = { novas, falhadas: r.falhadas };
  } catch (e) {
    console.error(e);
    txt.textContent = "Erro ao importar: " + e.message;
  }
  setTimeout(() => (painel.hidden = true), 6000);
  return correuBem;
}

/* ---------------------------------------------------------------- PWA */
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
