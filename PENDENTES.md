# Pendentes

## Próximo
- [x] Criar o projeto Firebase `kart-garagem` (Firestore em eur3), preencher `js/config.js`, ativar login Google e email, publicar `firestore.rules`.
- [x] GitHub Pages ativo (https://bhcsantos.github.io/kart-garagem/) e domínio autorizado no Firebase Authentication.
- [x] Importar as 70 sessões já descarregadas.

## App Android (Capacitor)
- [ ] Instalar Android Studio (SDK + JDK) e criar o projeto Capacitor a partir desta pasta.
- [ ] Módulo nativo (Kotlin) para o registador por WiFi, só leitura:
  - ligar à rede do registador com `WifiNetworkSpecifier` e prender os sockets a essa rede (não tem internet);
  - UDP `aim-ka` para a porta 36002 a cada 0,5 s (keepalive);
  - TCP 2000: hello `STCP`, pedidos `STNC` só de LIST_DIR (5,4) e READ_FILE (2,4) — nunca comandos que escrevam ou apaguem;
  - listar `1:/mem`, descarregar sessões novas e `0:/_odo_.bin`, passar os bytes ao `js/xrk.js`.
- [ ] Botão "Descarregar do registador" só visível na app Android.
- [ ] Teste fechado na Google Play (12 testadores, 14 dias) antes de publicar.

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
