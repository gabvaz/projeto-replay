# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit.

## Repositório / produção

- [ ] Revisar e mergear `feat/modo-arena-wifi-pi` na `main` (produção já roda este branch).
- [ ] Branch antigo `feat/delete-clip` (24/09) no GitHub: conferir se já foi absorvido e apagar.
- [ ] Token Cloudflare "loop-replay-deploy" não expira — decidir expiração/rotação.
- [ ] Apagar no painel o device duplicado "Pi Arcoplay" (agent 0.5.0, parado desde 10/12).
- [ ] Clips de teste gravados em casa estão públicos em `/arenas/arcoplay` — apagar (portal `/arena` → Clips).

## Pendente de decisão / produção

- [ ] **Deploy** de `feat/wizard-mudanca-arena` (migration 0012 + Worker com o painel Remoto).
- [ ] Na Pi: passo 5 → **Instalar manutenção remota** + **Atualizar agent** (0.7.0).
- [ ] Instalar **Tailscale no notebook** de campo (o Procurar Pi já tenta o 100.x da Pi).

## Ideias (não combinadas)

- Painel: editor visual do `cameras.json` (hoje é JSON) e botão "trocar Wi‑Fi" remoto (arriscado: se errar, só o hotspot salva).
- Comando remoto pra salvar uma rede Wi‑Fi nova *sem* trocar (prepara a troca de senha da arena).

## Produto / comercial

- [ ] Tabela de custo do Loop por quadra (Pi, ESP, câmera, switch PoE, botões) e proposta comparável à concorrência (referência vista: entrada ~R$ 800–1.000 e R$ 200/quadra/mês com equipamento em comodato).
- [ ] Definir modelo de equipamento (venda × comodato) e quantas câmeras por Pi (loadtest 6 câmeras na Pi 3: `edge/loadtest-6cam.mjs`).
