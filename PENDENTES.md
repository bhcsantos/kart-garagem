# Pendentes

## Próximo
- [x] Criar o projeto Firebase `kart-garagem` (Firestore em eur3), preencher `js/config.js`, ativar login Google e email, publicar `firestore.rules`.
- [x] GitHub Pages ativo em https://kart.enchemais.pt/ (CNAME na Cloudflare; o endereço antigo do github.io redireciona) e domínio autorizado no Firebase Authentication.
- [x] Importar as 70 sessões já descarregadas.

## App Android (Kotlin, pasta `android/`)
- [x] Módulo só de leitura para o registador por WiFi, com testes contra um registador simulado.
- [x] Descarregar, enviar para a conta, resumo no fim e retoma de descargas interrompidas.
- [x] Testado num telemóvel real (27/12/2026, versão 1.17): login Google e descarga do MyChron.
- [x] APK nas versões do GitHub, com página de instalação (`app.html`) e aviso de versão nova dentro da app.
- [ ] Google Play (opcional; pede teste fechado).

## Funcionalidades
- [ ] Partilha com família/equipa (modelo Master/membros com convites, como nos postos).
- [ ] Transferência de kart/motor com histórico para outro utilizador.
- [ ] Motores como entidade própria (trocar o motor entre chassis sem perder as horas).
- [ ] Lembretes por email/push via GitHub Actions, reutilizando `js/manutencao.js`.
- [ ] Apagar a conta de login a partir da app.
- [ ] Comparar voltas entre sessões e por pista.
- [ ] iOS (precisa de conta Apple Developer).

## A confirmar
- [ ] Unidades do `_odo_.bin` (segundos/metros) contra o menu Contadores do aparelho.
- [ ] Melhor volta de 15,956 s a 08/10 (anomalia; a app ignora melhores voltas abaixo de 30 s no painel).
- [ ] Sessões com data 01/01/2015 (sem hora GPS).
