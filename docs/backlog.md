# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit. Atualizado em 15/12/2026.

## Repositório / produção

- [ ] Branch antigo `feat/delete-clip` (24/09) no GitHub: conferir se já foi absorvido e apagar.
- [ ] Arena de teste **Arcoplay 2** (a Pi de teste está registrada nela): apagar ou pausar quando a Pi voltar pra Arcoplay.
- [ ] Branches já juntados na main (`feat/bench-codificador`, `feat/chip-video-autoteste`, `fix/autoteste-fonte`, `docs/atualiza-15-12` e os anteriores da sessão de 14–15/12): apagar no GitHub.
- Token Cloudflare "loop-replay-deploy": **sem validade** (decisão de 14/12). Não tem permissão de DNS/Email Routing — isso foi feito pelo painel da Cloudflare.

## Na Pi / campo

- [ ] **Teste D**: rede reserva (hotspot "loop") — tirar a internet da Pi e ver ela entrar no hotspot e voltar.
- [ ] **Testar desempenho na arena, com jogo** (cena com movimento): decidir o bitrate do chip (até 2,5 × 1,5 Mbps) olhando tempo, tamanho e qualidade.
- [ ] Ligar o **controlador de memória do cgroup** (`cgroup_enable=memory` no `/boot/firmware/cmdline.txt` + reboot) pra o `MemoryMax=500M` valer e o painel mostrar a memória do serviço. Fazer com a Pi parada; hoje a RAM sobra (mínimo 489 MB livres no pior caso).
- [ ] Instalar **Tailscale no notebook** de campo (o Procurar Pi já tenta o 100.x da Pi).

## Melhorias combinadas / próximas

- [ ] **Painel novo** (`/painel-novo`, ver [painel-novo.md](painel-novo.md)): comparar com o `/painel` e decidir se substitui (aí apagar `web/src/admin/pages` e o que só o atual usa).

- [ ] Fila de replays sobreviver a reinício do agent (hoje `_fila/` em RAM é limpa no boot; replays na fila se perdem).
- [ ] Atualizar o firmware do ESP pela Pi (sem levar o notebook).
- [ ] Configurar várias câmeras de fábrica de uma vez (hoje, duas no mesmo IP de fábrica = uma por vez).
- [ ] Nome por botão e "testar botão" no painel.
- [ ] Alerta de buffer **por câmera** (hoje `buffer_alive` é verdadeiro se qualquer câmera grava).
- [ ] `SuccessExitStatus=SIGKILL` no `replay-agent.service` (desde a 0.11.3 o agent sai com SIGKILL de propósito; o systemd registra "failed" no stop — só cosmético). Precisa de reinstalação/atualização do serviço.

## Ideias (não combinadas)

- Roteador 4G de reserva como item comercial pra locais críticos.
- Gráfico do sinal Wi‑Fi, RAM e tempos de replay no tempo (histórico de `heartbeats`).
- Painel: botão "trocar Wi‑Fi" remoto (arriscado: se errar, só o hotspot salva).

## Produto / comercial

- [ ] Tabela de custo do Loop por quadra (Pi, ESP, câmera, switch PoE, botões) e proposta comparável à concorrência (referência vista: entrada ~R$ 800–1.000 e R$ 200/quadra/mês com equipamento em comodato).
- [ ] Definir modelo de equipamento (venda × comodato) e quantas câmeras por Pi. Medido 15/12 na Pi 3 B+ com 4 câmeras 720p: 12 h sem reinício, 40–49 °C com cooler, replay ~11 s, RAM com folga. Loadtest 6 câmeras: `edge/loadtest-6cam.mjs`.
