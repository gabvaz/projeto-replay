# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit.

## Repositório / produção

- [ ] Revisar e mergear `feat/modo-arena-wifi-pi` na `main` (produção já roda este branch).
- [ ] Branch antigo `feat/delete-clip` (24/09) no GitHub: conferir se já foi absorvido e apagar.
- [ ] Token Cloudflare "loop-replay-deploy" não expira — decidir expiração/rotação.
- [ ] Apagar no painel o device duplicado "Pi Arcoplay" (agent 0.5.0, parado desde 10/12).
- [ ] Clips de teste gravados em casa estão públicos em `/arenas/arcoplay` — apagar (portal `/arena` → Clips).

## Wizard (`setup/`)

- [ ] **Passo 6:** detectar Pi já registrada (`EDGE_TOKEN` no `edge.env`) e oferecer **"Manter device atual"** em vez de criar outro.
- [ ] **Atalho "Só adicionar câmera":** após passos 3–4, ir direto a Rede → Câmeras → RF **mesclando** com o `cameras.json` existente (hoje o passo 8 regrava tudo).
- [ ] **"Só atualizar agent"** (passo 5) também liberar o próximo passo.
- [ ] **Lista de RF:** agrupar códigos repetidos ("7591105 · 3×").
- [ ] **Rotação da câmera** no passo 8 (`rotation` 0/90/270 já existe no `cameras.json`).
- [ ] **Gravador (DVR/NVR):** "Descobrir RTSP" com escolha de **canal** (hoje fixo no canal 1).
- [ ] Progresso do wizard só vive na aba aberta (recarregar volta ao início) — persistir em `localStorage`.

## Produto / comercial

- [ ] Tabela de custo do Loop por quadra (Pi, ESP, câmera, switch PoE, botões) e proposta comparável à concorrência (referência vista: entrada ~R$ 800–1.000 e R$ 200/quadra/mês com equipamento em comodato).
- [ ] Definir modelo de equipamento (venda × comodato) e quantas câmeras por Pi (loadtest 6 câmeras na Pi 3: `edge/loadtest-6cam.mjs`).
