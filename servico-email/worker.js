// Serviço de envio dos emails da conta (Cloudflare Worker).
// O site pede; o serviço gera o link no Firebase e envia o email desenhado pela Brevo.
//
// Segredos (só na Cloudflare, nunca aqui): FIREBASE_CHAVE (JSON da conta de serviço) e BREVO_CHAVE.
// Ligação KV: LIMITES (contadores de pedidos, apagam-se sozinhos).

const PROJETO = "kart-garagem";
const ORIGENS = ["https://kart.enchemais.pt"];
const REMETENTE = { name: "Kart EncheMais", email: "kart@enchemais.pt" };
// A Brevo dá 300 emails por dia, partilhados com o EncheMais: o kart nunca gasta mais de 100.
const MAX_DIA = 100, MAX_EMAIL_DIA = 6, MAX_IP_HORA = 10;

const TIPOS = {
  confirmar: {
    pedido: "VERIFY_EMAIL",
    assunto: "Confirma o teu email no Kart EncheMais",
    titulo: "Confirma o teu email",
    texto: ["Falta só confirmares que o email ", " é teu para a conta no Kart EncheMais ficar completa."],
    botao: "Confirmar o email", imagem: "email-botao-confirmar.png", largura: 197,
    fim: "Se não foste tu a criar a conta, ignora este email.",
  },
  "palavra-passe": {
    pedido: "PASSWORD_RESET",
    assunto: "Muda a tua palavra-passe do Kart EncheMais",
    titulo: "Muda a tua palavra-passe",
    texto: ["Recebemos um pedido para mudar a palavra-passe da conta ", " no Kart EncheMais."],
    botao: "Mudar a palavra-passe", imagem: "email-botao-palavra-passe.png", largura: 234,
    fim: "Se não foste tu a pedir, ignora este email. A tua palavra-passe continua igual.",
  },
};

export default {
  async fetch(req, env) {
    const origem = req.headers.get("Origin");
    if (!ORIGENS.includes(origem)) return new Response("Não permitido", { status: 403 });
    const cors = { "Access-Control-Allow-Origin": origem, Vary: "Origin" };
    const dizer = (status, estado) => Response.json({ estado }, { status, headers: cors });
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" } });
    }
    if (req.method !== "POST") return dizer(405, "metodo");
    try {
      return dizer(...await tratar(req, env));
    } catch (e) {
      console.error(e.message); // sem emails nem chaves; o site recorre ao envio normal do Firebase
      return dizer(502, "falhou");
    }
  },
};

async function tratar(req, env) {
  const corpo = await req.text();
  if (corpo.length > 6000) return [413, "grande"];
  let d;
  try { d = JSON.parse(corpo); } catch { return [400, "pedido"]; }
  const tipo = Object.hasOwn(TIPOS, d?.tipo) ? TIPOS[d.tipo] : null;
  if (!tipo) return [400, "pedido"];

  const agora = new Date().toISOString();
  const ip = await resumo(req.headers.get("CF-Connecting-IP") || "?");
  if (!await contar(env, `ip:${ip}:${agora.slice(0, 13)}`, MAX_IP_HORA, 3600)) return [429, "muitos"];

  let email;
  if (tipo.pedido === "VERIFY_EMAIL") {
    // Só o dono da conta pede a confirmação, e só para o email dessa conta.
    const quem = await lerToken(d.idToken);
    if (!quem?.email) return [401, "sessao"];
    if (quem.email_verified) return [200, "confirmado"];
    email = quem.email;
  } else {
    email = typeof d.email === "string" ? d.email.trim().toLowerCase() : "";
    if (email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return [400, "email"];
  }

  const chaveEmail = await resumo(email.toLowerCase());
  if (await env.LIMITES.get(`pausa:${chaveEmail}`)) return [429, "muitos"];
  await env.LIMITES.put(`pausa:${chaveEmail}`, "1", { expirationTtl: 60 });
  if (!await contar(env, `em:${chaveEmail}:${agora.slice(0, 10)}`, MAX_EMAIL_DIA, 86400)) return [429, "muitos"];

  const link = await gerarLink(env, tipo.pedido, email);
  if (!link) { // não existe conta: a resposta é igual, para ninguém descobrir quem está registado
    await new Promise((r) => setTimeout(r, 200 + Math.random() * 300));
    return [200, "enviado"];
  }
  if (!await contar(env, `total:${agora.slice(0, 10)}`, MAX_DIA, 86400)) return [429, "muitos"];
  await enviar(env, tipo, email, link);
  return [200, "enviado"];
}

/** Soma um pedido; devolve false se já passou do limite. */
async function contar(env, chave, max, segundos) {
  const n = Number(await env.LIMITES.get(chave)) || 0;
  if (n >= max) return false;
  await env.LIMITES.put(chave, String(n + 1), { expirationTtl: segundos + 60 });
  return true;
}

async function gerarLink(env, requestType, email) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/projects/${PROJETO}/accounts:sendOobCode`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await acesso(env)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requestType, email, returnOobLink: true }),
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok && d.oobLink) {
    const u = new URL(d.oobLink);
    u.searchParams.set("lang", "pt-PT");
    return u.href;
  }
  const erro = d.error?.message || "";
  if (/^(EMAIL_NOT_FOUND|USER_NOT_FOUND|USER_DISABLED)/.test(erro) || (r.ok && !d.oobLink)) return null;
  throw new Error(`Firebase ${r.status} ${erro.slice(0, 60)}`);
}

async function enviar(env, tipo, email, link) {
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_CHAVE, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      sender: REMETENTE, replyTo: REMETENTE, to: [{ email }], subject: tipo.assunto,
      htmlContent: html(tipo, email, link),
      textContent: `${tipo.titulo}\n\n${tipo.texto[0]}${email}${tipo.texto[1]}\n\n${tipo.botao}: ${link}\n\n${tipo.fim}\n\nKart EncheMais\nhttps://kart.enchemais.pt`,
    }),
  });
  if (!r.ok) throw new Error(`Brevo ${r.status}`);
}

/* ---------- Google: token de acesso da conta de serviço e leitura do token do utilizador ---------- */

const b64u = (dados) => btoa(String.fromCharCode(...new Uint8Array(dados))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const deB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const bytes = (s) => new TextEncoder().encode(s);
const resumo = async (s) => b64u(await crypto.subtle.digest("SHA-256", bytes(s))).slice(0, 22);
const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

let guardado = null; // token de acesso, vale uma hora
async function acesso(env) {
  const agora = Math.floor(Date.now() / 1000);
  if (guardado && guardado.ate > agora + 60) return guardado.token;
  const c = JSON.parse(env.FIREBASE_CHAVE);
  const parte = (o) => b64u(bytes(JSON.stringify(o)));
  const base = `${parte({ alg: "RS256", typ: "JWT" })}.${parte({
    iss: c.client_email, scope: "https://www.googleapis.com/auth/identitytoolkit",
    aud: "https://oauth2.googleapis.com/token", iat: agora, exp: agora + 3600,
  })}`;
  const der = deB64u(c.private_key.replace(/-----[^-]+-----|\s/g, ""));
  const chave = await crypto.subtle.importKey("pkcs8", der, RSA, false, ["sign"]);
  const jwt = `${base}.${b64u(await crypto.subtle.sign(RSA.name, chave, bytes(base)))}`;
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) throw new Error(`Google ${r.status} ${d.error || ""}`);
  guardado = { token: d.access_token, ate: agora + (d.expires_in || 3600) };
  return guardado.token;
}

/** Confirma a assinatura do Firebase e devolve o conteúdo do token, ou null se não for válido. */
async function lerToken(token) {
  try {
    const [h, p, s] = token.split(".");
    const cab = JSON.parse(new TextDecoder().decode(deB64u(h)));
    const d = JSON.parse(new TextDecoder().decode(deB64u(p)));
    const agora = Date.now() / 1000;
    if (cab.alg !== "RS256" || d.aud !== PROJETO || d.iss !== `https://securetoken.google.com/${PROJETO}` || !d.sub || !(d.exp > agora) || !(d.iat < agora + 60)) return null;
    const { keys } = await (await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com", { cf: { cacheTtl: 3600 } })).json();
    const jwk = keys.find((k) => k.kid === cab.kid);
    if (!jwk) return null;
    const chave = await crypto.subtle.importKey("jwk", jwk, RSA, false, ["verify"]);
    return await crypto.subtle.verify(RSA.name, chave, deB64u(s), bytes(`${h}.${p}`)) ? d : null;
  } catch { return null; }
}

/* ---------- Desenho do email ---------- */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function html(t, email, link) {
  const l = esc(link);
  // O botão é uma imagem: no modo escuro, o Gmail clareia o texto escuro e ele perde-se no amarelo. Sem imagens, fica o texto.
  return `<!doctype html><html lang="pt-PT"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${t.assunto}</title></head><body style="margin:0;padding:0;background-color:#f3f5f8;">
<div style="padding:24px 12px;background-color:#f3f5f8;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" align="center" style="max-width:520px;margin:0 auto;background-color:#ffffff;border:1px solid #d9dfe7;border-radius:12px;overflow:hidden;">
<tr><td style="padding:0;background-color:#17398a;"><a href="https://kart.enchemais.pt/" style="text-decoration:none;color:#ffffff;"><img src="https://kart.enchemais.pt/email-topo.png" width="520" alt="Kart EncheMais" style="display:block;width:100%;height:auto;border:0;color:#ffffff;font-size:24px;font-weight:bold;"></a></td></tr>
<tr><td style="padding:20px 28px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding-right:10px;"><img src="https://kart.enchemais.pt/email-logo.png" width="40" height="40" alt="" style="display:block;border:0;"></td><td style="font-size:20px;font-weight:bold;color:#14202e;">Kart <span style="color:#1f4fa8;">EncheMais</span></td></tr></table></td></tr>
<tr><td style="padding:18px 28px 8px;color:#14202e;font-size:16px;line-height:24px;">
<h1 style="margin:0 0 14px;font-size:24px;line-height:30px;color:#17398a;">${t.titulo}</h1>
<p style="margin:0 0 22px;">${t.texto[0]}<strong>${esc(email)}</strong>${t.texto[1]}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="background-color:#f7b92c;border-radius:10px;"><a href="${l}" style="display:block;color:#0b1733;text-decoration:none;"><img src="https://kart.enchemais.pt/${t.imagem}" width="${t.largura}" height="48" alt="${t.botao}" style="display:block;border:0;border-radius:10px;color:#0b1733;font-size:16px;line-height:48px;font-weight:bold;text-align:center;"></a></td></tr></table>
<p style="margin:22px 0 0;">${t.fim}</p>
<p style="margin:18px 0 20px;color:#5b6878;font-size:13px;line-height:19px;">O botão não funciona? Copia este link para o browser:<br><a href="${l}" style="color:#1f4fa8;word-break:break-all;">${l}</a></p>
</td></tr>
<tr><td style="padding:16px 28px 20px;border-top:1px solid #d9dfe7;color:#5b6878;font-size:13px;line-height:19px;"><strong style="color:#14202e;">Kart EncheMais</strong><br>Tempos, contadores do motor, manutenção e custos do teu kart.<br>Dúvidas? Responde a este email ou escreve para <a href="mailto:kart@enchemais.pt" style="color:#1f4fa8;">kart@enchemais.pt</a>.</td></tr>
</table>
</div></body></html>`;
}
