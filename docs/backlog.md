# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit.

## Repositório / produção

- [ ] Branch antigo `feat/delete-clip` (24/09) no GitHub: conferir se já foi absorvido e apagar.
- [ ] Arena de teste **Arcoplay 2** (a Pi de teste está registrada nela): apagar ou pausar quando a Pi voltar pra Arcoplay.
- Token Cloudflare "loop-replay-deploy": **sem validade** (decisão de 14/12).

## Na Pi / campo

- [ ] Passo 5 → **Instalar manutenção remota** (de novo: agora inclui o `loop-guard`) + **Atualizar agent** (0.8.0) — Worker com 0.8.0 já em produção. Depois, painel → Remoto → Diagnóstico.
- [ ] Instalar **Tailscale no notebook** de campo (o Procurar Pi já tenta o 100.x da Pi).

## Ideias (não combinadas)

- Roteador 4G de reserva como item comercial pra locais críticos.
- Gráfico do sinal Wi‑Fi no tempo (histórico de `heartbeats`).

- Painel: editor visual do `cameras.json` (hoje é JSON) e botão "trocar Wi‑Fi" remoto (arriscado: se errar, só o hotspot salva).
- Comando remoto pra salvar uma rede Wi‑Fi nova *sem* trocar (prepara a troca de senha da arena).

## Produto / comercial

- [ ] Tabela de custo do Loop por quadra (Pi, ESP, câmera, switch PoE, botões) e proposta comparável à concorrência (referência vista: entrada ~R$ 800–1.000 e R$ 200/quadra/mês com equipamento em comodato).
- [ ] Definir modelo de equipamento (venda × comodato) e quantas câmeras por Pi (loadtest 6 câmeras na Pi 3: `edge/loadtest-6cam.mjs`).
