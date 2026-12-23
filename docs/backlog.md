# Backlog — pendências e melhorias

Lista viva. Ao concluir um item, remova daqui e registre no commit. Atualizado em 23/12/2026 (prioridades decididas com o dono em 15/12).

## Repositório / produção

- Token Cloudflare "loop-replay-deploy": **sem validade** (decisão de 14/12). Não tem permissão de DNS/Email Routing — isso foi feito pelo painel da Cloudflare.
- A arena **Arcoplay** (`arcoplay`, Pi de teste registrada nela) segue em produção. Quadras ainda com nomes de teste (`teste-0-i`, `teste-01..03`) — renomear quando as câmeras forem pras quadras de verdade. O `public_key` delas (`arcoplay2…`) não muda (vai no QR).

## Agora (decidido 15/12)

- [ ] **Tirar o `/painel-antigo`** depois de um tempo sem uso (apagar `web/src/admin/pages` e o que só ele usa; manter o redirecionamento de `/painel-novo`).
- [ ] **Testar na Pi** o “Conectar agora” (Wi‑Fi) com uma rede ruim de propósito (senha errada) e ver a volta automática — feito só no código/testes da nuvem (0.18.0).

## Em breve / a conversar

- [ ] **Sistema da Pi em modo só leitura** (overlay na raiz; gravação só em `/var/lib/replay` e `/etc/replay`): desligar no tranco deixa de estragar o cartão. Incidente 21/12: pendrive genérico perdeu o `/usr` depois de dois desligamentos bruscos; a Pi voltou num SD novo com o backup do `edge.env`/`cameras.json`. Junto: padronizar **cartão High Endurance** (nada de pendrive) no kit de instalação.

- [ ] **Teste D**: rede reserva (hotspot "loop") — tirar a internet da Pi e ver ela entrar no hotspot e voltar.
- [ ] **Testar desempenho na arena, com jogo** (cena com movimento): decidir o bitrate do chip (até 2,5 × 1,5 Mbps) olhando tempo, tamanho e qualidade.
- [ ] Ligar o **controlador de memória do cgroup** (`cgroup_enable=memory` no `/boot/firmware/cmdline.txt` + reboot) pra o `MemoryMax=500M` valer e o painel mostrar a memória do serviço. Medir antes de travar o limite (o ffmpeg conta dentro do serviço). Em avaliação.
- [ ] **Faixa das câmeras pouco comum em instalação nova** (ex.: `10.77.0.x` em vez de `192.168.10.x`) — evita na origem a rede do local na mesma faixa (a 0.19.0 já protege as câmeras e avisa). Mexe no wizard, `loop-ctl eth-cams`, vigia, configuração de câmera de fábrica e docs; Arcoplay fica como está. Só vale se aparecer arena com roteador em 10.x.
- [ ] Testar internet por cabo com **adaptador USB de verdade**: plugar → painel mostra cabo em ~2 min; tirar → volta pro Wi‑Fi; e com rede em `192.168.10.x` (cabo desligado + aviso).
- [ ] Configurar várias câmeras de fábrica de uma vez (hoje, duas no mesmo IP de fábrica = uma por vez).
- [ ] **Atualizar várias Pis de uma vez** (todas ou uma arena por vez, sempre disparado pelo dono — nada de atualização automática, decisão de 16/12), com volta automática à versão anterior se a Pi não der sinal em 2 min (`agent.prev.mjs` já existe). Quando houver mais de uma arena.
- [ ] **“Sem som”** na câmera `arcoplay2567`: provável que o modelo não tenha microfone — dono vai verificar. (16/12: replay com som ligado saiu sem faixa de áudio.)
- [ ] **Marcas falsas de quadro-chave:** o chip de vídeo da Pi marca no arquivo quadros-chave que não são (a cada ~2 s). O Cortar já desvia deles (versão `054168e1`); o replay inteiro continua com as marcas. Conferir no iPhone se avançar na barra mostra imagem quebrada; se mostrar, o conserto é no agent.
- [ ] Testar no celular de verdade. **Android (S25, 22/12):** arrastar, zoom pelo botão, abrir o Cortar, dia/hora/quadra e “voltar” ok; falta pinça, dois toques, segurar pra prévia, Enviar/Salvar (inteiro e trecho) e o “voltar” fechando só o Cortar. **iPhone:** tudo, com autoplay.

## Painel do dono da arena

Cada parte só com o ok do dono do produto.

1. ~~Início, logo e vídeo~~: no ar desde 23/12 (versão `7736fe8c`). Falta: criar a conta de dono da Arcoplay, testar com a Pi de verdade e num celular real.
2. Ao vivo: escolher a quadra e o tempo, iniciar, mandar o link e encerrar (chave do YouTube guardada e protegida).
3. Replay de teste, pausar câmera, relatório pra patrocinador e aviso quando a arena cair.

## Plano da experiência do jogador (22/12, depois de comparar com o Gravaê)

Uma etapa por vez, cada uma publicada só com o ok do dono.

1. ~~Interface nova, mesmas funções~~: no ar desde 22/12 (versão `15501858`).
2. **Voltar ao Loop:** “Meus lances” sem cadastro (com aviso de expiração), arena favorita, ícone na tela inicial, barra de navegação embaixo.
3. **Compartilhar:** link do jogo pro grupo, vídeo vertical pra Stories, câmera lenta.
4. **Receita e controle:** patrocinador clicável com relatório, arena com senha.
5. **Depois:** dois ângulos no mesmo lance; ao vivo no site só pra torneio ou jogo marcado.

Outra melhoria vista no caminho: a foto do replay tem 480 px de largura e agora aparece grande; subir pra ~960 px é no agent (vale pros replays novos).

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
