// Lógica de manutenção: partilhada pela página e (mais tarde) pelos lembretes
// do GitHub Actions, como o lembretes.js dos postos. Sem dependências.

export const CONTADOR_BASE = "System"; // total do aparelho, não é reposto pelo utilizador

const ROTAX = "Manual Rotax 125 MAX evo (ed. 04/2024), cap. 4, p. 8-9.";
const CHASSIS = "Referência genérica (a OTK não publica intervalos): ajusta ao teu uso.";

/** Planos de manutenção que se podem aplicar a um kart. */
export const PLANOS = {
  rotax125evo: {
    nome: "Rotax 125 MAX evo (Senior/Junior/Mini/Micro)",
    tarefas: [
      { nome: "Filtro de combustível: inspecionar", ajuda: "filtro-combustivel", componente: "Motor", intervaloHoras: 2, notas: `Verificar sujidade. ${ROTAX}` },
      { nome: "Óleo da caixa: verificar nível", ajuda: "oleo-caixa-nivel", componente: "Motor", intervaloHoras: 2, notas: `Completar se necessário. ${ROTAX}` },
      { nome: "Rolamento da campânula da embraiagem", ajuda: "rolamento-campanula", componente: "Embraiagem", intervaloHoras: 2, notas: `Limpar e lubrificar; substituir se necessário. ${ROTAX}` },
      { nome: "RAVE: limpar mangueiras", ajuda: "rave", componente: "Motor", intervaloHoras: 2, notas: `Com ar comprimido. ${ROTAX}` },
      { nome: "Filtro de ar: limpar e olear", ajuda: "filtro-ar", componente: "Motor", intervaloHoras: 5, notas: `E depois de cada sessão à chuva; substituir se danificado. ${ROTAX}` },
      { nome: "Engrenagens do veio de equilíbrio: inspecionar", ajuda: "veio-equilibrio", componente: "Motor", intervaloHoras: 10, notas: `Substituir se gastas. ${ROTAX}` },
      { nome: "Engrenagem do motor de arranque", ajuda: "motor-arranque", componente: "Motor", intervaloHoras: 10, notas: `Limpar e lubrificar os vedantes dos rolamentos. ${ROTAX}` },
      { nome: "Maxilas da embraiagem: inspecionar", ajuda: "maxilas-embraiagem", componente: "Embraiagem", intervaloHoras: 10, notas: `Substituir se gastas. ${ROTAX}` },
      { nome: "Silenciador: substituir material de amortecimento", ajuda: "silenciador", componente: "Escape", intervaloHoras: 10, notas: ROTAX },
      { nome: "Filtro de combustível: substituir", ajuda: "filtro-combustivel-trocar", componente: "Motor", intervaloHoras: 50, intervaloDias: 365, notas: `Pelo menos uma vez por ano. ${ROTAX}` },
      { nome: "Óleo da caixa: substituir", ajuda: "oleo-caixa-trocar", componente: "Motor", intervaloHoras: 50, intervaloDias: 365, notas: `Pelo menos uma vez por ano. ${ROTAX}` },
      { nome: "Inspeção completa do motor (Service Center Rotax)", ajuda: "inspecao-50h", componente: "Motor", intervaloHoras: 50,
        notas: `Pistão, cavilha e gaiola, biela e rolamentos, rolamentos da cambota, veio de equilíbrio, vedante da bomba de água. ${ROTAX}` },
      { nome: "Corrente", ajuda: "corrente", componente: "Transmissão", intervaloKm: 500, notas: CHASSIS },
      { nome: "Rolamentos do eixo", ajuda: "rolamentos-eixo", componente: "Chassis", intervaloKm: 1500, intervaloDias: 365, notas: CHASSIS },
    ],
  },
};

/** Verificações a cada sessão (não dependem de horas). */
export const VERIFICACOES_SESSAO = {
  rotax125evo: {
    antes: ["Carreto: desgaste e deformação dos dentes", "Bomba de água: óleo ou água no furo de fuga do cárter", "Circuito de refrigeração: aperto e fugas"],
    depois: ["Escape: lubrificar contra a corrosão"],
  },
};

export const TAREFAS_EXEMPLO = [
  { nome: "Pistão e segmentos", componente: "Motor", intervaloHoras: 15 },
  { nome: "Revisão completa do motor", componente: "Motor", intervaloHoras: 30 },
  { nome: "Vela", componente: "Motor", intervaloHoras: 10 },
  { nome: "Embraiagem (verificar)", componente: "Transmissão", intervaloHoras: 10 },
  { nome: "Corrente", ajuda: "corrente", componente: "Transmissão", intervaloKm: 500 },
  { nome: "Rolamentos do eixo", ajuda: "rolamentos-eixo", componente: "Chassis", intervaloKm: 1500, intervaloDias: 365 },
];

/** Última leitura de cada contador de um kart: { nome: leitura } */
export function ultimasLeituras(contadores, kartId) {
  const out = {};
  for (const c of contadores) {
    if (c.kartId !== kartId) continue;
    const a = out[c.nome];
    if (!a || c.em > a.em) out[c.nome] = c;
  }
  return out;
}

export function leituraBase(contadores, kartId) {
  return ultimasLeituras(contadores, kartId)[CONTADOR_BASE] || null;
}

const dias = (deIso, hoje) => Math.floor((Date.parse(hoje) - Date.parse(deIso.slice(0, 10))) / 864e5);

/** Estado de uma tarefa: ok / aviso / vencida, % usado e quanto falta. */
export function estadoTarefa(t, base, hoje = new Date().toISOString().slice(0, 10)) {
  const seg = base?.segundos ?? t.ultSegundos ?? 0;
  const met = base?.metros ?? t.ultMetros ?? 0;
  const usadoH = Math.max(0, (seg - (t.ultSegundos ?? seg)) / 3600);
  const usadoKm = Math.max(0, (met - (t.ultMetros ?? met)) / 1000);
  const usadoD = t.ultData ? dias(t.ultData, hoje) : null;
  const partes = [];
  if (t.intervaloHoras) partes.push(["h", usadoH / t.intervaloHoras, t.intervaloHoras - usadoH]);
  if (t.intervaloKm) partes.push(["km", usadoKm / t.intervaloKm, t.intervaloKm - usadoKm]);
  if (t.intervaloDias && usadoD != null) partes.push(["dias", usadoD / t.intervaloDias, t.intervaloDias - usadoD]);
  const pior = partes.reduce((a, p) => (!a || p[1] > a[1] ? p : a), null);
  const pct = pior ? pior[1] : 0;
  const aviso = (t.avisoPct || 85) / 100;
  return {
    ...t,
    usadoHoras: +usadoH.toFixed(2),
    usadoKm: +usadoKm.toFixed(1),
    usadoDias: usadoD,
    pct: +(pct * 100).toFixed(1),
    estado: pct >= 1 ? "vencida" : pct >= aviso ? "aviso" : "ok",
    falta: pior ? { unidade: pior[0], valor: +pior[2].toFixed(1) } : null,
  };
}

const ORDEM = { vencida: 0, aviso: 1, ok: 2 };
export function tarefasComEstado(tarefas, contadores, kartId, hoje) {
  const base = leituraBase(contadores, kartId);
  return tarefas
    .filter((t) => t.kartId === kartId && t.ativa !== false)
    .map((t) => estadoTarefa(t, base, hoje))
    .sort((a, b) => ORDEM[a.estado] - ORDEM[b.estado] || b.pct - a.pct);
}

/** Resumo de custos: total, por categoria, por mês e custo por hora de pista. */
export function resumoCustos(manutencoes, despesas, sessoes) {
  const linhas = [
    ...manutencoes.filter((m) => m.custo != null).map((m) => ({ data: m.data, categoria: "Manutenção", valor: +m.custo })),
    ...despesas.map((d) => ({ data: d.data, categoria: d.categoria || "Outros", valor: +d.valor || 0 })),
  ];
  const soma = (l) => l.reduce((s, x) => s + x.valor, 0);
  const agrupar = (f) => {
    const g = {};
    for (const l of linhas) g[f(l)] = (g[f(l)] || 0) + l.valor;
    return Object.entries(g).map(([chave, total]) => ({ chave, total }));
  };
  const total = soma(linhas);
  const desde = linhas.map((l) => l.data).filter(Boolean).sort()[0] || null;
  const horas = desde
    ? sessoes.filter((s) => s.data >= desde.slice(0, 10)).reduce((a, s) => a + (s.duracaoMs || 0), 0) / 3.6e6
    : 0;
  return {
    total,
    manutencao: soma(linhas.filter((l) => l.categoria === "Manutenção")),
    outras: soma(linhas.filter((l) => l.categoria !== "Manutenção")),
    porCategoria: agrupar((l) => l.categoria).sort((a, b) => b.total - a.total),
    porMes: agrupar((l) => (l.data || "").slice(0, 7)).sort((a, b) => a.chave.localeCompare(b.chave)),
    desde,
    horasPista: +horas.toFixed(2),
    porHora: horas > 0.05 ? +(total / horas).toFixed(2) : null,
  };
}
