# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit.

## Repositório / produção

- [ ] Revisar e mergear `feat/modo-arena-wifi-pi` na `main` (produção já roda este branch).
- [ ] Branch antigo `feat/delete-clip` (24/09) no GitHub: conferir se já foi absorvido e apagar.
- [ ] Token Cloudflare "loop-replay-deploy" não expira — decidir expiração/rotação.
- [ ] Apagar no painel o device duplicado "Pi Arcoplay" (agent 0.5.0, parado desde 10/12).
- [ ] Clips de teste gravados em casa estão públicos em `/arenas/arcoplay` — apagar (portal `/arena` → Clips).

## Wizard (`setup/`)

- [ ] **Atalho "Só adicionar câmera":** pular direto de 3–4 para Câmeras (o passo 8 já carrega o `cameras.json` da Pi; falta o atalho na navegação).
- [ ] **Gravador (DVR/NVR):** "Descobrir RTSP" com escolha de **canal** (hoje fixo no canal 1).
- [ ] Modo A: um botão único "Procurar câmeras" juntando Scan cams, Scan factory e a descoberta do Modo B.
- [ ] Painel: revogar em lote devices parados há muitos dias.

## Diagnóstico remoto (pós-incidente 14/12)

- [ ] **Painel:** mostrar `net` (IPs da Pi) no detalhe do device e virar alerta quando vier `net_clash` (`payloadIssues` em `src/index.ts` — exige deploy do Worker).
- [ ] Instalar **Tailscale no notebook** de campo (o Procurar Pi já tenta o 100.x da Pi).
- [ ] Wizard: botão “Tirar cabo da faixa do Wi‑Fi” direto no aviso do passo 7.
- [ ] Atualizar o agent da Pi para 0.6.1 (passo 5 → Atualizar agent).

## Produto / comercial

- [ ] Tabela de custo do Loop por quadra (Pi, ESP, câmera, switch PoE, botões) e proposta comparável à concorrência (referência vista: entrada ~R$ 800–1.000 e R$ 200/quadra/mês com equipamento em comodato).
- [ ] Definir modelo de equipamento (venda × comodato) e quantas câmeras por Pi (loadtest 6 câmeras na Pi 3: `edge/loadtest-6cam.mjs`).
