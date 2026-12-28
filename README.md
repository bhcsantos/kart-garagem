# Kart EncheMais

App para pilotos de karting: tempos por volta, contadores do motor (horas e km), manutenção com alertas e custos.
Multi-utilizador: cada piloto entra com a sua conta e guarda o histórico dos seus karts.

- **Web (PC e telemóvel):** HTML/JS sem passo de compilação, publicado no GitHub Pages; instalável como PWA.
- **Dados:** Firebase Authentication + Cloud Firestore (com cache offline).
- **Android (`android/`):** app nativa pequena em Kotlin que abre o site e lhe dá uma ponte (`js/nativo.js`) para descarregar
  do registador por WiFi (só leitura) e entrar com a conta Google. Compila no GitHub Actions (`android.yml`);
  `android-ecra.yml` abre-a num emulador. No `main`, cada alteração em `android/` publica uma versão com o APK;
  o texto do aviso na app vem de `android/novidades.txt`.

## Estrutura

| Ficheiro | O que faz |
|---|---|
| `index.html`, `css/style.css` | Página da app (login, painel, sessões, contadores, manutenção, custos, conta) |
| `js/app.js` | Interface |
| `js/db.js` | Firebase: login e leitura/escrita no Firestore |
| `js/config.js` | Configuração pública do projeto Firebase |
| `js/xrk.js` | Leitura dos ficheiros do registador (`.xrz/.hrz`, `.xri`, `summary1.csv`, `_odo_.bin`) |
| `js/manutencao.js` | Estado das tarefas e resumo de custos (partilhado com os futuros lembretes) |
| `firestore.rules` | Regras de segurança: cada utilizador só acede a `users/{uid}/…`; `setores/` é de leitura comum e só o gestor escreve |
| `ajuda.html`, `privacidade.html` | Ajuda e política de privacidade |

## Modelo de dados (Firestore)

```
users/{uid}                      perfil (nome, email, último acesso)
users/{uid}/karts/{id}           nome, chassis, motor, notas
users/{uid}/sessoes/{kart_aNNNN} kartId, data, hora, pista, piloto, nVoltas, melhorMs, mediaMs, duracaoMs, voltas[]
users/{uid}/contadores/{id}      kartId, em, nome (System, Usr 1…), segundos, metros, origem
users/{uid}/tarefas/{id}         kartId, nome, intervaloHoras/Km/Dias, avisoPct, ultSegundos/ultMetros/ultData
users/{uid}/manutencoes/{id}     kartId, tarefaId, data, descricao, segundos, metros, custo
users/{uid}/despesas/{id}        kartId (opcional), data, categoria, descricao, valor
```

## Correr localmente

Qualquer servidor estático serve, por exemplo:

```
npx http-server -p 8080 -c-1
```

O login Google só funciona em domínios autorizados no Firebase (`localhost` já vem autorizado).

## Publicar

- Regras: `firebase deploy --only firestore:rules`
- Site: GitHub Pages a partir do ramo `main` (pasta raiz).

---
Projeto independente, sem ligação a fabricantes de registadores de dados.
