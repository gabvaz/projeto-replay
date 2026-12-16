# Painel novo — diagnóstico de UX/UI e o que mudou

**Desde 16/12/2026 este é o `/painel`.** O anterior segue em **`/painel-antigo`** por um tempo (depois sai: apagar `web/src/admin/pages` e o que só ele usa); `/painel-novo/…` redireciona pra mesma tela em `/painel/…`. Os dois usam a mesma API (`/admin/*`), a mesma sessão e os mesmos dados.

Até 16/12 foi a versão nova em `/painel-novo`, lado a lado com o atual. Abaixo, o diagnóstico que motivou a troca.

## 1. Diagnóstico (painel atual, 15/12/2026)

Analisado em produção (só leitura) com a arena Arcoplay 2 e a Pi de teste, e no código de `web/src/admin/`.

### Geral (navegação, ações, nomes)

- **Menu na ordem errada.** “Dispositivos” é a tela mais usada no dia a dia (saúde das Pis, remoto) e é o **último** item; “Equipamentos”, hoje vazia, vem antes. Nada no menu avisa que há Pi offline ou fatura atrasada: é preciso abrir cada tela.
- **Nomes diferentes pra mesma coisa.** Dispositivo / Pi / Pis / Raspberry Pi / “Grana” (no celular) / Financeiro. Botões de criar: “Nova arena”, “+ Quadra”, “+ Dispositivo”, “+ Equipamento”, “Criar”, “Gerar token”. Gravar na Pi: “Salvar na Pi”, “Gravar na Pi”, “Gravar câmeras na Pi”.
- **Ações destrutivas com o mesmo peso das principais.** “Apagar” arena ao lado de “Editar”, no topo da página; “Revogar” em vermelho ao lado de “Remoto” em cada linha de Pi; “Reiniciar Pi” no meio das outras ações.
- **Confirmações nativas do navegador** (`confirm`/`alert`): visual diferente do resto, sem contexto e fáceis de confirmar sem ler.
- **Sem trilha de navegação.** Só o detalhe da arena tem “← Arenas”. O remoto e os eventos da Pi abrem em **janela (modal)**: sem endereço próprio, o “voltar” do navegador sai da tela, não dá pra mandar o link de uma Pi.

### Visão geral

- O que pede ação (alertas) está num cartão lateral, com o mesmo peso de “Uso diário”. Os 6 números do topo misturam operação e dinheiro sem ordem, e começam por “Arenas ativas: 0”.
- Alerta de Pi leva pra página da **arena**, não pra Pi; alerta de fatura não leva pra fatura. Os números não são clicáveis.

### Dispositivos (lista)

- A coluna “Dispositivo” virou um bloco de texto (internet, tempos de replay, RAM, IPs): cada linha tem ~10 linhas de altura, a tabela rola de lado e os botões (Eventos, Remoto, Revogar) ficam **fora da tela** em notebook.
- Os 4 números do topo repetem as contagens das abas logo abaixo.
- “Testar e-mail de aviso” ocupa o lugar da ação principal da página, sendo uma ferramenta rara.
- Não há como cadastrar uma Pi daqui (só dentro da arena).

### Remoto (janela da Pi)

- **Tudo numa janela só, com rolagem interna**: rede, 9 ações, Wi‑Fi, câmeras (lista, procurar, configurar, testar, adicionar), JSON avançado e histórico.
- **O resultado aparece longe do botão**: clica “Diagnóstico” no topo e o resultado surge no Histórico, no fim da janela. O histórico mostra JSON cru (ex.: “Disparar replay”) e nunca recolhe.
- Ações seguras, de atualização e de reinício misturadas, todas iguais.
- Câmeras: ações como links pequenos (“Ajustar vídeo”, “Disparar replay”, “girar”, “Remover”) lado a lado, sem hierarquia; o aviso “alterações não gravadas” e o botão “Gravar na Pi” aparecem embaixo da lista e somem da vista ao rolar. Adicionar câmera é um formulário longo sem ordem clara (procurar → configurar → testar → escolher quadra → adicionar → gravar).
- Eventos da Pi ficam em outra janela, separada do remoto.

### Arenas (lista)

- Filtro de status em lista suspensa, sem contagem. “Mensal —” não diz que falta contrato. Pi offline não se destaca no cartão.

### Arena (detalhe)

- “Apagar” no topo, ao lado de “Editar”.
- Resumo não mostra a saúde da arena (Pis, faturas, contrato): é preciso abrir 2 abas. “Acesso da arena” (contas do portal) fica escondido no fim do Resumo.
- Abas na ordem do cadastro, não do uso (Dispositivos e Clips depois de Quadras).
- Clips: sem atalho de dia anterior/seguinte, sem filtro por quadra, sem total; miniatura vazia vira um retângulo cinza.

### Financeiro

- Sem lista de contratos: pra ver quem paga quanto (ou quem está sem contrato) é preciso abrir arena por arena.
- Lista vazia (“Nenhuma fatura”) sem dizer o que fazer.

### Equipamentos

- Números do topo não filtram a lista. Lista vazia sem o botão de cadastrar.
- Cores: “Instalado” (e “Ativa”, nas arenas) usam o tom `lime`, que no tema é o **vermelho de alerta**: parece problema.

## 2. O que mudou (e por quê)

Código em `web/src/admin2/`. Reaproveita a API, os tipos e os modais que já funcionavam (`web/src/admin/` só ganhou `export` em alguns componentes e um rótulo opcional no formulário de Wi‑Fi — o painel atual continua igual).

### Regras que valem em todas as telas

| Regra | Por quê |
|---|---|
| **Trilha no topo** (“Arenas › Arcoplay 2”, “Dispositivos › Pi …”) em toda tela fora do menu | Sempre se sabe onde está e como voltar um nível. |
| **Ação principal = botão branco no canto direito do cabeçalho**; secundárias discretas à esquerda dela | Um lugar só pra procurar “o que eu faço aqui”. |
| **Destrutivas no menu “⋯”** (Apagar arena, Revogar, Remover câmera, Anular fatura, Apagar clip, Desativar conta), sempre com confirmação | Não se clica por engano; o que é comum fica em destaque. |
| **Confirmações do próprio painel** no lugar do `confirm()`/`alert()` do navegador, com título, explicação e o verbo no botão (“Revogar”, “Gravar na Pi”) | Mesmo visual, dá pra ler o que vai acontecer. Os textos de segurança são os mesmos de antes. |
| **Nomes fixos**: criar = “Nova/Novo …” · gravar config na Pi = “Gravar na Pi” · formulário = “Salvar” · “Dispositivo” no menu e títulos (“Pi” só no texto) | Antes: “+ Quadra”, “Criar”, “Gerar token”, “Salvar na Pi”, “Pis”, “Grana”… |
| **Filtros em botões com contagem** (no lugar de abas soltas e listas suspensas) e guardados no endereço (`?f=offline`, `?status=active`) | Um clique filtra, o número já aparece, e os atalhos de outras telas caem na lista filtrada. |
| **Vermelho só pra problema** (offline, atraso, falha); “Ativa”/“Instalado” em verde | A cor volta a significar alguma coisa. |
| **Lista vazia diz o que fazer** e, quando faz sentido, traz o botão (“Nova quadra”, “Novo equipamento”) | Sem beco sem saída. |

### Navegação

- Menu em dois grupos, na ordem de uso: **Operação** (Início, Dispositivos, Arenas) e **Gestão** (Financeiro, Equipamentos). No celular, os mesmos 5 itens com os mesmos nomes.
- **Contadores no menu**: Dispositivos mostra quantas Pis estão offline ou com alerta; Financeiro, quantas faturas estão atrasadas — de qualquer tela.
- **“Ver esta tela no painel atual”** no rodapé do menu: abre a mesma tela em `/painel` pra comparar.
- Abas e filtros ficam no endereço: “voltar” do navegador e links funcionam.

### Início (era “Visão geral”)

- **“Precisa de atenção” vem primeiro**, com um botão em cada linha que leva **onde se resolve**: “Abrir dispositivo” (a Pi, não a arena) e “Ver faturas atrasadas”. Ordem: offline → saúde → faturas. **Vários alertas da mesma Pi viram uma linha só** (na Pi de teste com 5 alertas: 5 linhas → 1).
- Sem alerta: uma faixa verde “Tudo certo: 4/4 Pis online e nenhuma fatura em atraso”.
- Números separados em **Operação** (Pis online, Clips hoje, Views 30d) e **Negócio** (Arenas ativas, MRR, Em atraso). Os que têm lista **são clicáveis** e abrem a lista já filtrada.
- Uso diário e Arenas mais ativas embaixo, com os mesmos dados.

### Dispositivos (lista)

- **Uma linha por Pi, sem rolagem lateral**: status, alertas (numa linha própria, embaixo), Botão 7d, Temp., Buffer, Fila, Uptime e Versão. Os detalhes técnicos (internet, tempos de replay, RAM, IPs) foram pra página da Pi.
- **A linha inteira abre a Pi.** Revogar saiu da lista (vai no “⋯” da Pi).
- Filtros com contagem (Ativos, Offline, Com alerta, Revogados) + **busca por Pi ou arena**. Os 4 números do topo, que repetiam as abas, viraram uma linha: “2/4 online · Agent 0.11.3 (2), 0.10.0 (1) · 2 desatualizadas”.
- **“Novo dispositivo” aqui** (escolhendo a arena na janela) — antes só dentro da arena.
- “Testar e-mail de aviso” desceu pra um cartão “Avisos por e-mail”, que explica quando eles saem.
- Pis paradas há mais de 7 dias: o aviso continua, com “Revogar parados…” discreto e confirmação listando cada uma.

### Pi (página nova — substitui as janelas “Remoto” e “Eventos”)

Endereço próprio (`/painel-novo/dispositivos/:id`), dá pra mandar o link e voltar.

- **Cabeçalho**: status, arena (link), versão do agent; ações mais usadas à vista (**Diagnóstico**, Foto das câmeras); “Revogar dispositivo” no “⋯”.
- **Abas** (`?aba=`): **Resumo · Câmeras e botões · Rede e Wi‑Fi · Manutenção · Eventos**. A aba Manutenção mostra quantos comandos estão rodando.
- **Resumo**: avisos no topo (offline, alertas, **agent desatualizado com o botão “Atualizar agent” ali mesmo**); números (Botão 7d, Temperatura, Buffer, Fila, Uptime, ESP); **Replays**, **Memória** e **Internet** em listas legíveis — o autoteste do codificador e os detalhes de RAM, que antes ficavam escondidos no *tooltip*, agora aparecem.
- **Manutenção**: ações agrupadas por intenção — **Verificar** (Diagnóstico, Foto, Testar desempenho), **Atualizar** (agent, scripts), **Reiniciar** (agent, Pi em vermelho) — cada uma com o **último resultado embaixo do botão**. Os **Resultados** ficam **ao lado** (não mais no fim da janela): o que você acabou de pedir abre destacado no topo; os antigos ficam recolhidos. Saídas em JSON viram frase (“Replay gravado e enviado · Ver na página da quadra”, “Falhou: …”, “4 câmeras lidas”), com “Ver saída completa”. Clicar “Diagnóstico” no cabeçalho já leva pra cá.
- **Rede e Wi‑Fi**: rede da Pi, as duas ações de rede (Cabo → 192.168.10.1, Reiniciar rede) com o resultado logo abaixo, e “Salvar rede Wi‑Fi”.
- **Eventos**: eventos do agent com filtros em botões e os alertas (abertos primeiro) lado a lado — antes era outra janela.

### Câmeras e botões (dentro da Pi)

Mesma lógica e mesmos comandos de antes; muda a organização.

- **Cada câmera é um cartão**: nome da quadra, IP, leitura do vídeo (com os avisos “fora da faixa”), botões RF, girar. **Ação principal visível: “Disparar replay”**; “Ajustar vídeo” e “Remover câmera” no “⋯”.
- **O resultado de cada ação aparece no próprio cartão** (aperte o botão agora…, replay gravado, vídeo ajustado), não numa lista embaixo de tudo.
- **“Alterações ainda não gravadas na Pi” vira uma faixa fixa no topo** com “Gravar na Pi” e “Descartar” — não some ao rolar.
- **Adicionar câmera em 3 passos numerados**: 1 Encontrar (Procurar câmeras → Usar/Configurar) · 2 Testar usuário e senha · 3 Escolher a quadra e adicionar (só libera depois do teste). Os botões viraram botões de verdade (antes eram links pequenos).
- Erro ao adicionar mostra o motivo (“escolha a quadra”, “teste a câmera primeiro”); antes aparecia “Erro inesperado”.
- “Edição avançada (JSON)” continua, no fim da aba.

### Arenas (lista)

- Filtros por status com contagem (e no endereço, pra “Arenas ativas” do Início cair filtrado) + busca.
- Cartão mostra a **saúde em cor só quando há problema**: “1 de 2 Pi offline” e “1 fatura(s) em atraso” em vermelho; “Sem contrato” escrito, no lugar de “—”.

### Arena (detalhe)

- Trilha “Arenas › nome”. Cabeçalho: **Abrir galeria** e **Editar**; **Apagar arena** foi pro “⋯” (a confirmação digitando o nome continua).
- **Abas na ordem de uso**: Resumo · Dispositivos · Quadras · Clips · Financeiro · Equipamentos · **Acesso ao portal** (aba própria, com contagem — antes ficava no fim do Resumo).
- **Resumo começa pela saúde**: Dispositivos (x/y online, quais estão offline), Contrato (valor ou “sem contrato”) e Faturas (atrasadas/em aberto) — cada cartão abre a aba certa. Depois os números de 30 dias, o gráfico e o contato (com “Editar”).
- **Dispositivos**: a mesma lista da tela Dispositivos (cada linha abre a Pi) + “Novo dispositivo”.
- **Quadras**: “Nova quadra” no lugar de “+ Quadra”; cada linha com **Cartaz**, **Página** e **Editar** com nome (antes dois ícones sem texto).
- **Clips**: **setas de dia anterior/seguinte e “Hoje”**, **filtro por quadra com contagem**, total no título, miniatura vazia com ícone; “Apagar clip” no “⋯” com confirmação.
- **Financeiro**: igual em conteúdo; anular/reabrir no “⋯”; lista vazia explica que as faturas saem do contrato.
- **Equipamentos**: **“Ceder do estoque” novo** — escolhe um item do estoque e cede à arena sem sair da página (antes: ir em Equipamentos, editar o item, trocar a arena, salvar).
- **Acesso ao portal**: “Nova conta” no topo; a senha gerada aparece numa faixa com **Copiar** e **Enviar no WhatsApp**; por conta, “Resetar senha” (ou “Reativar”) à vista e “Desativar” no “⋯”.

### Financeiro

- Números do topo clicáveis (Recebido → pagas, A receber → em aberto, Em atraso → atrasadas); filtros em botões, com o de atrasadas em vermelho quando há atraso.
- Cada fatura: **“Dar baixa” é o único botão em destaque**; anular/reabrir no “⋯”.
- **Seção “Contratos” nova**: todas as arenas com a mensalidade ou “Sem contrato”, e **“Criar contrato” direto daqui** (abre a mesma janela de contrato). Reajuste e encerramento continuam na arena.

### Equipamentos

- Números do topo filtram a lista; status em botões com contagem; tipo e busca ao lado.
- Linha: **Editar** à vista; Histórico e Devolver ao estoque no “⋯” (com confirmação).
- Lista vazia com “Novo equipamento”.

### Itens pedidos depois (15/12)

| Pedido | Onde | Como ficou |
|---|---|---|
| **Excluir quadra** | Arena › Quadras › “⋯” › Apagar quadra | Digita o nome pra confirmar. Apaga a quadra e os replays dela (vídeos no R2 + registros); os números de uso da arena ficam; equipamento ligado a ela fica sem quadra. **Bloqueado enquanto uma Pi tiver câmera nela** (os replays seriam recusados) — a janela mostra qual Pi e leva às câmeras dela. Servidor: `DELETE /admin/courts/:id` (o painel atual não tem esse botão). |
| **Câmera nas quadras** | Arena › Quadras | Cada quadra mostra a câmera que grava pra ela: IP, girada, Pi, se está **gravando** (heartbeat) ou só na config, e o modelo do equipamento ligado à quadra. “Sem câmera” em amarelo. Clicar leva às câmeras daquela Pi. |
| **Quadra nas câmeras** | Pi › Câmeras e botões | O cartão agora é “Câmera 192.168.10.12” com a etiqueta **Quadra X · mudar** (antes o título era a quadra e o IP ficava miúdo). |
| **Mudar câmera de quadra** | Pi › Câmeras e botões › “mudar” (ou “⋯” › Mudar de quadra) | Escolhe a quadra (ou cria uma nova). Se ela já tem câmera, **troca as duas**. Botões RF ficam com a quadra (o controle está nela); dá pra marcar “levar os botões junto”. Avisa se a quadra de origem fica com botão e sem câmera. Vale depois de “Gravar na Pi”. |
| **Endereço (slug) da arena** | Arena › Editar | Campo “Endereço da arena” (`/arenas/…`). **Acompanha o nome** enquanto era o gerado do nome; dá pra editar à mão ou voltar com “Usar o nome”. O **endereço antigo continua funcionando** e redireciona (tabela `venue_key_history`, migration 0017); o QR das quadras não muda (o código da quadra é o mesmo e a página corrige a arena na URL). Endereço já usado por outra arena é recusado com mensagem clara. |

| **Link da página da câmera** | Pi › Câmeras e botões (no cartão: “Página da câmera”, e no “⋯”), Procurar câmeras (“Página”) e Arena › Quadras (ícone ao lado do IP) | Abre `http://<ip da câmera>/` numa aba nova. **Abre do seu computador**, então só funciona estando na rede das câmeras (no local, ligado no switch ou na rede da arena) ou com Tailscale com rota pra essa faixa — a dica no link explica. De longe: “Ajustar vídeo” ou o túnel do wizard. |
| **Redes Wi‑Fi da Pi** | Pi › Rede e Wi‑Fi › Redes Wi‑Fi salvas na Pi | “Ler redes da Pi” lista as redes que ela conhece (SSID, em uso, reserva, aberta/com senha, prioridade, conecta sozinha). **Trocar senha** (rede em uso: não cai, a senha nova vale na próxima conexão) e **Esquecer rede** no “⋯” (bloqueado pra rede em uso; aviso extra na reserva). Depois de editar, relê sozinho. Precisa do **agent 0.11.4** (“Atualizar agent”) e dos **scripts novos** (“Atualizar scripts”, por causa do `loop-ctl wifi-edit`); com agent antigo o painel avisa. “Adicionar rede Wi‑Fi” continua embaixo. |

| **E-mail e senha do admin** | Menu › **Minha conta** (rodapé do menu; ícone no topo no celular) | Trocar o e-mail de acesso e a senha, sempre pedindo a senha atual. E-mail já usado por outra conta (admin ou arena) é recusado. **Trocar a senha encerra as outras sessões abertas** (outros navegadores) e mantém a atual. Efeito do deploy: como a assinatura do cookie mudou, quem estiver logado entra de novo uma vez. |

| **Som do replay** | Pi › Câmeras e botões › “Som” em cada câmera | Desligado por padrão. Ligar pede confirmação (o replay fica num link público e pega conversas: avisar os jogadores). Vale depois de “Gravar na Pi”; a leitura da câmera mostra se o som está chegando ou se a câmera não manda áudio. Precisa do agent 0.12.0. |
| **Patrocinadores** | Arena › **Patrocinadores** (painel) e **/arena/patrocinadores** (portal da arena) | Cadastro com nome + logo (PNG/JPEG até 500 KB, até 12), ativo/pausado, trocar imagem, apagar. **Editor de layout**: quadro 9:16 com os logos — arrastar pra mover, puxar o canto pra redimensionar, posições prontas (faixa embaixo, faixa em cima, cantos, coluna à direita) e a área do lance marcada pra evitar. Os logos ficam **gravados no vídeo** (aparecem no download e no compartilhamento) e numa faixa “Patrocínio” embaixo do replay e da quadra no site. Vale pros replays novos; a Pi baixa em até 1 min. |

| **Acesso remoto às câmeras** | Pi › Rede e Wi‑Fi › **Acesso às câmeras pelo Tailscale** | “Ligar” faz a Pi virar ponte do Tailscale pra rede das câmeras. O painel mostra o passo a passo pra aprovar a rota no Tailscale (uma vez por Pi) e avisa quando foi aprovada. A partir daí, “Página da câmera” (cartões, procurar câmeras e Arena › Quadras) abre `http://192-168-10-X-via-<nº da Pi>/` — de qualquer lugar, no computador com Tailscale. Cada Pi tem seu número, então arenas com a mesma faixa 192.168.10.x não se misturam. “Desligar” desfaz. |
| **Recorte do replay** | Pi › Câmeras › cartão da câmera › **Recorte** | Foto atual da câmera com o quadro 9:16 por cima: arrastar move (setas do teclado também), o controle de zoom vai até 2×, “Centro, sem zoom” volta ao padrão. Ao lado, a prévia do replay já com os patrocinadores da arena. Aviso quando o zoom deixa a imagem borrada pra resolução da câmera. O cartão mostra o recorte atual; vale depois de “Gravar na Pi”. |
| **Formato do replay** | Pi › Câmeras › cartão › **Formato** · Arena › Patrocinadores › **Layout do replay** | Cada câmera escolhe “Em pé (9:16)” ou “Deitado (16:9)” (trocar zera o recorte; o editor de recorte passa a usar o quadro do formato). O layout dos patrocinadores tem uma aba por formato, com posições prontas ajustadas ao quadro deitado; o portal da arena usa o mesmo editor. |

### Não mudou

API, regras de negócio, dados, permissões, textos de confirmação de risco, o que cada comando da Pi faz, login (mesma tela e mesma sessão) e o painel atual em `/painel`.

## 3. Como comparar

- Local: `npm run build:web && npx wrangler dev --local` → `http://127.0.0.1:8787/painel` (atual) e `/painel-novo` (novo), mesma sessão. O rodapé do menu novo abre a mesma tela no atual.
- Em produção, só com deploy (seguir README › Deploy). As duas versões convivem: `/painel-novo` não substitui nada.
