# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit. Atualizado em 15/12/2026 (prioridades decididas com o dono).

## Repositório / produção

- Token Cloudflare "loop-replay-deploy": **sem validade** (decisão de 14/12). Não tem permissão de DNS/Email Routing — isso foi feito pelo painel da Cloudflare.
- A arena **Arcoplay** (`arcoplay`, Pi de teste registrada nela) segue em produção. Quadras ainda com nomes de teste (`teste-0-i`, `teste-01..03`) — renomear quando as câmeras forem pras quadras de verdade. O `public_key` delas (`arcoplay2…`) não muda (vai no QR).

## Agora (decidido 15/12)

- [ ] **Painel novo vira o `/painel`** (`/painel-novo`, ver [painel-novo.md](painel-novo.md)); o atual fica em `/painel-antigo` por um tempo e depois sai (apagar `web/src/admin/pages` e o que só ele usa). Recorte, formato, Tailscale, redes Wi‑Fi e Minha conta só existem no novo.
- [ ] **Fila de replays no disco**: sobreviver a reinício do agent (hoje `_fila/` em RAM é limpa no boot; replays na fila se perdem — aconteceu em 15/12). Aguardando ok depois da conversa de riscos.
- [ ] **Gravar câmeras sem reiniciar o agent**: reler o `cameras.json` a quente e reiniciar só o ffmpeg da câmera que mudou. Hoje todo “Gravar na Pi” (recorte, formato, som) deixa ~30 s sem replay e reseta o ESP. Fazer junto com a fila no disco. Aguardando ok depois da conversa de riscos.
- [ ] Atualizar o firmware do ESP pela Pi (sem levar o notebook): precisa da ferramenta de gravação na Pi.
- [ ] **ESP informar versão, tempo ligado e motivo do último reset** no HB (mostrar no painel; diz se travou ou reiniciou). Exige regravar o firmware uma vez pelo notebook.
- [ ] Nome por botão, "testar botão" e **último aperto por botão** no painel (“Quadra 2: último aperto há 4 dias” denuncia pilha fraca ou controle perdido).
- [ ] **Status e alerta de buffer por câmera** (hoje `buffer_alive` é verdadeiro se qualquer câmera grava; o “câmera ligada” do site usa esse sinal global e pode acender na quadra cuja câmera parou).
- [ ] `SuccessExitStatus=SIGKILL` no `replay-agent.service` (desde a 0.11.3 o agent sai com SIGKILL de propósito; o systemd registra "failed" no stop — só cosmético). Precisa de reinstalação/atualização do serviço.
- [ ] **Gráfico** do sinal Wi‑Fi, RAM e tempos de replay no tempo (histórico de `heartbeats`).
- [ ] Painel: **trocar Wi‑Fi remoto** (arriscado: se errar, só o hotspot salva — testar volta automática à rede anterior).

## Em breve / a conversar

- [ ] **Teste D**: rede reserva (hotspot "loop") — tirar a internet da Pi e ver ela entrar no hotspot e voltar.
- [ ] **Testar desempenho na arena, com jogo** (cena com movimento): decidir o bitrate do chip (até 2,5 × 1,5 Mbps) olhando tempo, tamanho e qualidade.
- [ ] Ligar o **controlador de memória do cgroup** (`cgroup_enable=memory` no `/boot/firmware/cmdline.txt` + reboot) pra o `MemoryMax=500M` valer e o painel mostrar a memória do serviço. Medir antes de travar o limite (o ffmpeg conta dentro do serviço). Em avaliação.
- [ ] Configurar várias câmeras de fábrica de uma vez (hoje, duas no mesmo IP de fábrica = uma por vez).
- [ ] **Atualizar várias Pis de uma vez** (todas ou uma arena por vez), com volta automática à versão anterior se a Pi não der sinal em 2 min (`agent.prev.mjs` já existe). Quando houver mais de uma arena.
- [ ] **Testes automáticos**: funções puras do agent (`storyFilter`/`normCrop`/escala dos patrocinadores) e rotas principais do Worker, rodando junto do typecheck. Em avaliação.
- [ ] **“Sem som”** na câmera `arcoplay2567`: provável que o modelo não tenha microfone — dono vai verificar.
- [ ] Testar no celular de verdade (Android e iPhone): arrastar no replay em tela cheia, segurar pra prévia, Enviar/Salvar de um e de vários, autoplay no iPhone.

## Ideias de produto (da pesquisa de concorrentes, 15/12 — conversar depois)

- Relatório para o patrocinador (visualizações e envios dos replays com o logo, por mês).
- Link da sessão do grupo (“Quadra 1, hoje, 20h às 21h”) pra mandar no WhatsApp.
- Câmera lenta no fim do replay (o lance de novo em 0,5×).
- Relatório de uso para o dono da arena (apertos, visualizações, downloads por quadra e horário).
- Lance da semana com votação na página da arena.
- Replay direto no WhatsApp (API oficial, custo por mensagem).
- Resumo automático da sessão (um vídeo com os lances do grupo + patrocínio).
- Modo torneio (placar e chave na página, com a live).
- Tela na quadra mostrando o último replay (página “modo TV”).
- Live: guardar a chave do YouTube por arena no painel.

## Produto / comercial

- [ ] Tabela de custo do Loop por quadra (Pi, ESP, câmera, switch PoE, botões) e proposta comparável à concorrência (referência vista: entrada ~R$ 800–1.000 e R$ 200/quadra/mês com equipamento em comodato). Dono vai trazer os custos.
- [ ] Definir modelo de equipamento (venda × comodato) e quantas câmeras por Pi. Medido 15/12 na Pi 3 B+ com 4 câmeras 720p: 12 h sem reinício, 40–49 °C com cooler, replay ~11 s, RAM com folga. Loadtest 6 câmeras: `edge/loadtest-6cam.mjs`.
