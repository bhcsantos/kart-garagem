// Pergunta à página aberta na app (por DevTools) se o site carregou e se a ponte responde.
const pag = (await (await fetch("http://localhost:9222/json")).json()).find((p) => p.type === "page");
const ws = new WebSocket(pag.webSocketDebuggerUrl);
await new Promise((r, f) => { ws.onopen = r; ws.onerror = f; });
const expression = `(async () => {
  const n = await import("./js/nativo.js");
  let ler = "sem resposta";
  try { await Promise.race([n.lerFicheiro("../x"), new Promise((_, f) => setTimeout(() => f(new Error("tempo")), 5000))]); ler = "LEU"; } catch (e) { ler = e.message; }
  const jpg = document.createElement("canvas").toDataURL("image/jpeg").split(",")[1];
  const tenta = (cmd, nome) => Promise.race([n.pedir(cmd, { nome, b64: jpg }, cmd).then((x) => x.tipo), new Promise((_, f) => setTimeout(() => f(new Error("tempo")), 8000))]).catch((e) => "erro: " + e.message);
  const imagem = { guardar: await tenta("guardarImagem", "teste.jpg"), fora: await tenta("guardarImagem", "../x.jpg"), partilhar: await tenta("partilhar", "teste.jpg") };
  return { imagem, url: location.href, ponte: n.disponivel(), guardados: await n.guardados(), ler, versao: navigator.userAgent.match(/KartGarage\\/(\\d+)/)?.[1], botao: document.querySelector("#entrarGoogle")?.offsetParent !== null };
})()`;
ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
const r = await new Promise((ok) => (ws.onmessage = (m) => ok(JSON.parse(m.data))));
const v = r.result?.result?.value;
console.log(JSON.stringify(v ?? r));
process.exit(v?.ponte && v.versao && v.imagem.guardar === "guardarImagem" && v.imagem.partilhar === "partilhar" && v.imagem.fora.startsWith("erro") && Array.isArray(v.guardados) && v.ler !== "LEU" && v.ler !== "tempo" && v.botao ? 0 : 1);
