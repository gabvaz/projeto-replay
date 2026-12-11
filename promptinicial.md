# Prompt inicial — abrir um chat/agente novo no Loop Replay

Copie o bloco abaixo como **primeira mensagem**, troque o que está entre `<…>` e apague as linhas que não se aplicam.
Funciona em agente com acesso ao repositório (Claude Code, Cursor etc.) e em chat comum — no chat, anexe os arquivos citados no passo 1.

---

```text
Você vai trabalhar no Loop Replay (repo gabvaz/projeto-replay): replay instantâneo para quadras esportivas.
Câmera RTSP → buffer na Raspberry Pi → controle RF 433 MHz (ESP32 + RXB6) dispara o clip → Cloudflare Worker
(D1 + R2) → página da quadra em https://loopreplay.com.br/arenas/<arena>/<quadra>.

1. Antes de qualquer coisa, leia nesta ordem:
   - CLAUDE.md (regras e armadilhas do repo)
   - README.md (estado atual, deploy)
   - docs/sistema.md (referência técnica) — e docs/setup.md se a tarefa envolver instalação/campo
   - docs/backlog.md (pendências combinadas)
   Não use docs/guia-replay.html nem o PDF: são históricos.

2. Confira o estado real antes de agir (pode ter mudado desde a última sessão):
   - git status, branch atual e últimos commits; se produção ainda roda o branch citado no README
   - se for mexer em banco: `npx wrangler d1 migrations list replay-db --remote`
   Me diga em 3–5 linhas o que encontrou e qual é o seu plano. Se a tarefa for clara, já comece.

3. Regras:
   - Responda em português do Brasil; commits em pt-BR (`feat: …`, `fix: …`), em branch a partir da main.
   - NÃO faça deploy, migration remota, push ou nada em produção sem eu pedir explicitamente.
     Quando eu pedir: siga a ordem do README › Deploy (bookmark do Time Travel, migration antes do código, conferir depois).
   - Nunca exponha segredos (.env, tokens, senha de câmera) em arquivos, commits ou saídas.
   - Nunca altere câmera/gravador/roteador de terceiros; probe de senha para no primeiro erro 401.
   - Rode `npm run typecheck` e teste o que der localmente (wrangler dev --local, Playwright, fakes) antes de dizer que terminou.
   - Se a tarefa mexer em tipos de evento, rotas públicas, outbox do agent ou line endings, releia a seção
     "Armadilhas conhecidas" do CLAUDE.md.
   - Ao terminar: atualize README/docs/sistema.md/docs/backlog.md se o comportamento mudou.

4. Ambiente:
   - Meu notebook é Windows (working tree CRLF, core.autocrlf=true). A Pi é Raspberry Pi 3 B+ com Raspberry Pi OS
     Bookworm, acessada pelo wizard (`npm run setup`) via SSH com a minha chave.
   - <Se você NÃO alcança a rede local/Pi: me peça os comandos para eu rodar e colar o resultado.>
   - <Credenciais Cloudflare: CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID no .env da raiz (não imprima o token).>

Tarefa: <descreva aqui o que quer — ex.: "implementar o item 'Manter device atual' do backlog (wizard, passo 6)">
Contexto extra: <arena, prints, logs, prazos — se houver>
Critério de pronto: <ex.: "testado com fakes + typecheck ok + PR aberto, sem deploy">
```

---

## Variações rápidas

**Instalação em campo (estou na arena):**

```text
Leia CLAUDE.md e docs/setup.md. Estou na arena <nome> com a Pi, o notebook e <câmeras próprias | câmeras do local>.
Situação agora: <o que já fiz / em que passo do wizard estou / print>.
Me guie passo a passo, uma etapa por vez, em mensagens curtas que eu consiga ler no celular.
Se precisar diagnosticar rede, me dê comandos de PowerShell prontos para colar.
```

**Só pergunta/análise (sem mexer em código):**

```text
Leia CLAUDE.md e docs/sistema.md. Não altere arquivos. Pergunta: <…>
```
