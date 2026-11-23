# Apresentador real: o que existe e o que falta

Nota de 22/11/2026. Origem: podcast em vídeo dos cursos com apresentadores gerados por IA (`podcast-cursos/`), em que uma apresentadora é uma pessoa real que autorizou o uso do rosto e da voz.

## Captura

Duas páginas no estúdio, dentro de Modelos:

- **Criar:** `/estudio/modelos/apresentadores/novo`. Um painel só: nome, de 3 a 6 fotos (arquivo ou câmera guiada), de 1 a 3 gravações de voz guiadas (microfone ou arquivo), termo de autorização e "Salvar". Ao salvar, vai para a lista.
- **Existentes:** `/estudio/modelos/apresentadores`. Cada apresentador com as fotos, a voz, quem autorizou, o estado **aguardando geração** e "Excluir".

O índice `/estudio/modelos` tem os atalhos "Novo apresentador real" e "Apresentadores reais".

A captura não chama HeyGen nem ElevenLabs e nada é cobrado. Pela câmera, a tela mostra a pose de cada foto (instrução, desenho e oval de enquadramento), com contagem de 3 s; na voz, o texto para ler fica à vista. A trava `ALLOW_PAID_PROVIDERS` e os tetos de gasto não foram tocados.

| Peça | Onde |
| --- | --- |
| Páginas | `apps/web/src/app/(studio)/estudio/modelos/apresentadores/` (lista) e `.../apresentadores/novo/` (criar); componentes em `apps/web/src/components/studio/library/presenter-capture.tsx` |
| Rotas | `GET/POST /api/library/presenter-captures`, `DELETE /api/library/presenter-captures/:id` (só `admin` e `author`) |
| Conferências e gravação | `apps/web/src/server/presenter-capture.ts`; medição com ffmpeg em `apps/web/src/server/media-probe.ts` |
| Banco | tabela `presenter_captures` (migrations `0026_apresentador_real` e `0027_voz_em_gravacoes`), repositório `packages/db/src/repositories/presenter-captures.ts` |
| Arquivos | `assets` com `metadata.presenterCapture`, em `<workspace>/presenter-captures/<id>/` no storage |
| Termo | `apps/web/src/lib/legal/presenter-consent.ts` (versão `2026-11-22-rascunho-2`, com o parágrafo do ajuste de visual; a `rascunho-1` continua valendo para o envio a fornecedor) |

Regras conferidas no servidor:

- **Autorização primeiro.** Sem o aceite, ou com aceite sobre uma versão do termo que não é a atual, nada é aberto nem guardado. Fica gravado: quem autorizou (nome e sobrenome; um nome só é recusado), quando, a versão e o sha256 do texto, se foi a própria pessoa ou um registro em nome dela, e a conta que registrou.
- **Fotos:** JPEG, PNG ou WebP pelos primeiros bytes; até 5 MB cada (o menor entre o limite de imagem do estúdio e o da imagem de referência do HeyGen em base64); lado menor de pelo menos 480 px; de 3 a 6; poses sem repetir; fotos diferentes entre si. O navegador reduz para 2048 px e regrava em JPEG antes de enviar (sai sem os metadados da câmera).
- **Voz:** de 1 a 3 gravações (abertura, explicação, perguntas e fecho), cada uma em MP3, WAV, OGG, M4A ou a gravação do navegador (WebM); até 10 MB cada; só áudio; de 10 s a 2 min cada e no máximo 3 min somadas, com a duração medida no servidor decodificando o arquivo. Áudio quase mudo é recusado.

Por que três gravações e no mesmo tom: a documentação do ElevenLabs para clonagem instantânea (consultada em 22/11/2026) recomenda de 1 a 2 minutos de áudio limpo somados, diz que o número de arquivos não importa, que mais de 3 minutos não melhora e pode piorar, e que a voz clonada copia velocidade, entonação, respiração e energia da gravação, então o tom precisa ser o mesmo em todas e igual ao que se quer nos vídeos. A tela dá, para cada gravação, o texto e como falar, mostra o volume ao vivo e soma o tempo, com a faixa ideal de 1 a 2 minutos. Uma gravação só é aceita, com aviso.
- **Acesso:** fotos e voz são lidas só por quem edita (`admin`, `author`), sem cache; aluno e revisor recebem 404. Não aparecem na biblioteca de mídia nem na lista de fundos.
- **Exclusão:** apaga o que existir no fornecedor, depois os arquivos do storage, a captura, a autorização e os registros dos arquivos. Sobra a auditoria sem nome (`presenter_capture.delete`).

## Geração do avatar e da voz (implementada em 22/11/2026)

Primeira execução real no mesmo dia, com aprovação do usuário: o HeyGen aceitou a foto de frente, gerou o avatar e as três câmeras dentro do Estúdio 7, e a ElevenLabs clonou a voz a partir das três gravações (plano starter, clonagem instantânea). Nenhum passo falhou. O que continua sem prova real: produzir vídeo com esse avatar e apagar o personagem e a voz no fornecedor.

Página de cada apresentador: `/estudio/modelos/apresentadores/<id>` (botão "Gerar avatar e voz" na lista).

1. **Orçamento.** Papel no letreiro, pronome e estúdio (só estúdios com zonas e imagem). O servidor devolve o que sai da plataforma, o que será criado, o custo estimado, a situação do teto de 24 h e a autorização registrada. Nada é chamado nem lido do storage.
2. **Aprovar e gerar.** Grava quem aprovou e quando (`presenter_captures.generation` + auditoria `presenter_capture.generate`, sem nome). No modo real, recusa com 402 se o teto de 24 h seria ultrapassado.
3. **Passos**, um por chamada, com o estado gravado antes do seguinte:
   - avatar pela foto: `POST /v3/avatars` `{ type: "photo", name, file }` no HeyGen, com **uma foto** (a de frente; sem ela, a de três quartos). WebP é convertido para JPEG antes;
   - 3 câmeras (esquerda, direita e 3/4) dentro do estúdio, derivadas do avatar, como no "Novo instrutor";
   - voz clonada: `POST /v1/voices/add` no ElevenLabs, com todas as gravações no mesmo pedido. Gravação do navegador (WebM ou MP4) e OGG são convertidos para MP3 a 192 kbps; MP3 e WAV vão como estão.
4. **Resultado.** Instrutor `real-<nome>-<fim do id>` (marcado `realPerson: { captureId }`, voz clonada embutida) e kit `estudio<N>-real-<nome>-<fim do id>` na biblioteca. A voz clonada **não** vira modelo de voz do catálogo, para não ser escolhida para um instrutor fictício.

| Peça | Onde |
| --- | --- |
| Máquina de passos | `packages/media/src/real-presenter.ts` (`advanceRealPresenter`), sobre a do instrutor fictício |
| HeyGen | `createCharacterFromPhoto`, `deleteAvatarGroup` em `packages/media/src/heygen-looks.ts` |
| ElevenLabs | `cloneVoice`, `findVoiceIdByName`, `deleteVoice` em `packages/media/src/elevenlabs.ts` |
| Servidor | `apps/web/src/server/presenter-generation.ts`; rota `GET/POST/DELETE /api/library/presenter-captures/:id/generation` |
| Tela | `apps/web/src/components/studio/library/presenter-generation.tsx` |

Travas, conferidas no servidor:

- **Autorização.** A versão do termo aceito precisa estar em `PROVIDER_SHARING_TERM_VERSIONS` (`apps/web/src/lib/legal/presenter-consent.ts`), conferida no orçamento, na aprovação e em cada passo. Um termo novo que não fale de fornecedor não entra na lista.
- **Gasto.** Nada é pedido sem a aprovação gravada. A trava `ALLOW_PAID_PROVIDERS` e os tetos não foram tocados: sem ela, tudo roda em demonstração (ids `sim_*`, nada sai do servidor). O modo real exige também `HEYGEN_API_KEY` e `ELEVENLABS_API_KEY`.
- **Sem pagar duas vezes.** Os visuais usam Idempotency-Key estável (captura + foto + tentativa). A clonagem não tem chave de idempotência no ElevenLabs: a voz leva o id da captura no nome e é procurada antes de clonar.
- **Ordem.** A voz só é enviada depois de o avatar e as câmeras ficarem prontos: se o HeyGen recusar a foto, nada da pessoa terá ido para o ElevenLabs.
- **Exclusão.** Excluir o apresentador apaga primeiro o personagem no HeyGen (`DELETE /v3/avatars/{grupo}`) e a voz no ElevenLabs (`DELETE /v1/voices/{id}`), depois o instrutor e o kit da biblioteca, os arquivos e os registros. "Apagar avatar e voz" faz só a primeira parte e devolve a captura a "aguardando geração". Se o servidor estiver em demonstração ou sem chaves e a geração for real, nada é apagado.
- **Fundo de vídeo.** A rota de produção recusa foto de captura como imagem de fundo; a de cenário já exigia imagem do grupo "Cenários".

## Produção do visual (implementada em 22/11/2026)

O avatar pela foto sai igual à foto (por exemplo, de camiseta). A produção do visual, o "modo vaidade", gera um visual novo da **mesma pessoa** no HeyGen antes das câmeras, com roupa, cabelo e luz escolhidos. Um teste manual pago (`podcast-cursos/_trabalho/teste-visual/vaidade-teste.mjs`) provou que funciona mantendo a pessoa: 48 s para uma camisa social azul-marinho, cabelo e barba alinhados e luz de estúdio. O retoque veio mais forte que o pedido e a pose não seguiu o texto; por isso o pedido insiste na textura natural da pele e na identidade.

**Parâmetros (listas fechadas, nenhum texto livre vai direto ao fornecedor):**

| Grupo | Opções |
| --- | --- |
| Roupa | manter a da foto; camiseta lisa; polo; camisa social; suéter ou malha (em "Camisas e polos"); blusa; vestido liso (em "Blusas e vestidos"); camisa social com blazer; blusa com blazer (em "Com blazer"). Sem separar por gênero na lógica |
| Cor da roupa | azul-marinho, branco, preto, cinza, bege, azul-claro, verde-escuro, vinho (amostra com nome); só com uma peça escolhida |
| Cabelo | manter; alinhado; penteado para trás; solto e alinhado; preso. Nunca muda cor nem comprimento |
| Barba | manter (padrão); aparada |
| Maquiagem | manter; leve e natural |
| Luz | manter; luz de estúdio suave |
| Retoque de pele | nenhum (padrão); leve (mantém a textura natural) |
| Observação | opcional, até 120 caracteres, saneada; entra por último como "Additional styling note (rules above win)". É recusada (com a palavra apontada) se falar de rosto, corpo, pele, idade, cor do cabelo, óculos, nudez ou tentar mandar ignorar as regras (`stylingNoteProblem`, em português e inglês) |

O pedido em inglês (`buildStylingPrompt`, até 1.000 caracteres) começa sempre pelos limites duros: mesma pessoa; não mudar traços, formato do rosto, cor dos olhos, tom de pele, corpo nem idade; não pôr nem tirar óculos; não mudar cor nem comprimento do cabelo; sem texto, logotipo ou outras pessoas. "Manter" não gera frase nenhuma. No pior caso (todas as opções), a observação inteira ainda cabe.

**Para quem ainda não gerou.** Na aprovação, a caixa "Parar depois do avatar para a produção do visual" vem marcada. Com ela, a geração para quando o avatar pela foto fica pronto e mostra o painel "Produção do visual": parâmetros em grupos, o avatar atual ao lado, "Calcular orçamento" (≈ 1 crédito por opção, mesma tabela, sem chamar fornecedor), "Aprovar e gerar" de 1 a 2 opções, e as opções lado a lado com o original ("antes" e "depois"). Para usar uma, é preciso marcar "Confirmo que {quem autorizou} viu e aprovou este visual"; depois disso as três câmeras do estúdio saem do visual escolhido (o avatar pela foto fica guardado como base). "Seguir sem produção" faz as câmeras saírem do avatar pela foto, como antes. Sem a caixa, nada muda em relação ao fluxo anterior.

**Para quem já está pronto.** Na página do apresentador, "Mudar o visual" abre os mesmos parâmetros. Ao usar um visual (marcação da pessoa e confirmação do custo das 3 câmeras, ≈ 3 créditos), as câmeras são geradas de novo à parte (`generation.restyle`). Só quando as três ficam prontas o instrutor e o kit da biblioteca são atualizados, com as mesmas chaves; até lá, o kit antigo continua valendo e o apresentador segue "pronto". A voz não muda. Cursos que já aplicaram o kit continuam com as câmeras antigas até o kit ser aplicado de novo (a tela avisa). Câmera recusada fica só na troca, com "Pedir de novo a câmera que falhou". Desistir antes de escolher fecha a troca.

Regras, conferidas no servidor:

- **Gasto.** Orçamento sem fornecedor; pedido só com `confirmPaid: true`, teto de 24 h no modo real e o mesmo freio de taxa (6 pedidos pagos por hora por workspace; um pedido de opções conta uma vaga). Em demonstração, nada sai do servidor.
- **Sem pagar duas vezes.** Cada opção usa Idempotency-Key estável (workspace + visual de origem + pedido + rodada + número da opção, `stylingIdempotencyKey`). O estado é gravado antes do passo seguinte; repetir um pedido que caiu no meio reaproveita as mesmas chaves. Pedir opções novas é outra rodada (chaves novas).
- **Falha não derruba.** Uma opção que o HeyGen não gera vira nota; a outra continua escolhível. Erro na troca de visual não tira o apresentador de "pronto".
- **Aprovação da pessoa.** Sem a marcação, nada é gravado e o visual não é usado. Ficam no estado (`generation.stylingApprovals`) quem da equipe marcou, quando, as opções usadas, a rodada e a versão do termo; e na auditoria `presenter_capture.styling_approve` (e `presenter_capture.styling_request` no pedido), sem nome nem a observação (só se houve observação).
- **Retratos.** As imagens das opções, a escolhida e o "antes" vêm para a pasta da captura como os outros retratos (`presenter-portraits.ts`), entram em `portraitAssetIds` e saem junto na exclusão. Na troca, os retratos das câmeras novas levam a rodada no nome, para não sobrescrever os das câmeras antigas que cursos ainda usam.
- **Exclusão no fornecedor.** As opções são geradas com o `avatar_id` do avatar pela foto e sem `avatar_group_id`, o que as guarda no mesmo personagem do HeyGen; apagar o personagem (`deleteAtProviders`) já as apaga. Nenhuma chamada a mais.
- **Termo.** A versão `2026-11-22-rascunho-2` acrescenta: a roupa, o cabelo, a maquiagem e a luz podem ser ajustados; rosto, corpo, tom de pele e idade não; cada visual é aprovado pela pessoa antes de ser usado. A produção também é permitida para quem aceitou a `rascunho-1`, porque a aprovação de cada visual é registrada. **A confirmar com o jurídico** (`docs/legal/pendencias.md`, seção 14).

| Peça | Onde |
| --- | --- |
| Parâmetros e pedido | `packages/media/src/presenter-styling.ts` (`buildStylingPrompt`, `normalizeStylingOptions`, `stylingIdempotencyKey`) |
| Máquina de passos | `packages/media/src/real-presenter.ts` (`requestRealPresenterStyling`, `chooseRealPresenterStyling`, `skipRealPresenterStyling`; `advanceRealPresenter` para na produção e anda a troca) |
| Servidor | `quoteStyling`, `requestStyling`, `chooseStyling`, `skipStyling` em `apps/web/src/server/presenter-generation.ts`; ações `styling_quote`, `styling_request`, `styling_choose`, `styling_skip` na rota da geração |
| Tela | `apps/web/src/components/studio/library/presenter-styling.tsx` (painel), ligado em `presenter-generation.tsx` |
| Estado | `presenter_captures.generation.styling`, `.restyle` e `.stylingApprovals` (JSON, sem migração) |

Sem prova real ainda: a produção pela tela não foi rodada nos fornecedores; o único teste pago foi o script manual.

## O que ainda falta

1. **Vídeo e exclusão reais.** A geração já rodou de verdade uma vez. Faltam o primeiro vídeo com o avatar real (para avaliar a semelhança e a sincronia labial) e um teste de exclusão no HeyGen e na ElevenLabs. O custo em dólar da geração não pôde ser medido: a carteira do HeyGen recebeu recarga no meio da execução.
2. **Aviso de IA no vídeo final.** O instrutor fica marcado (`realPerson`), mas o aviso não é inserido na composição nem no player. **Não publicar vídeo com apresentador real antes disso.**
3. **Custo.** A estimativa (≈ 1 crédito de API por visual) é a mesma do instrutor fictício e não está documentada pelo HeyGen para avatar por foto. A clonagem não tem preço por voz documentado; depende do plano e ocupa uma vaga. Esses pedidos não entram no "comprometido" do teto de 24 h (que soma só pedidos de vídeo e de IA): o teto é conferido na aprovação, mas a geração não o consome.
4. **Verificação de voz.** Se o ElevenLabs responder `requires_verification`, a tela avisa, e a verificação é feita na conta do ElevenLabs; a plataforma não confere depois.
5. **Uma foto só.** As outras fotos da captura não são usadas hoje. O HeyGen aceita outras fotos como visuais do mesmo personagem; ainda não sabemos se isso melhora a semelhança.
6. **Cópias fora do alcance da exclusão.** Curso que aplicou o kit guarda o nome e os ids das câmeras no rascunho; vídeos prontos ficam no storage. Falta a regra e, se for o caso, a rotina.
7. **Retenção e direitos do titular.** Sem prazo de guarda nem canal próprio para a pessoa (que em geral não tem conta) pedir a exclusão.

## Dúvidas em aberto

Decisões do usuário, com o padrão adotado por enquanto:

| Decisão | Padrão adotado |
| --- | --- |
| Texto do termo de autorização | Rascunho escrito por mim, versão `2026-11-22-rascunho-2` (com o ajuste de visual), sem revisão jurídica |
| Produção do visual para quem aceitou a `rascunho-1` | Permitida, porque cada visual é aprovado pela pessoa e a aprovação fica registrada; a confirmar com o jurídico |
| Quem pode cadastrar outra pessoa | Qualquer `admin` ou `author` do workspace, marcando "registro em nome dela, com autorização"; a tela não pede prova da autorização (documento assinado, gravação) |
| Prazo de guarda das fotos e da voz | Sem prazo: ficam até alguém excluir pela tela. Não há rotina de retenção |
| Quem pode excluir | Qualquer `admin` ou `author`, não só quem registrou |
| Idade | O termo declara 18 anos ou mais; a tela não confere |

Para confirmar com fornecedores e jurídico:

- Os termos do HeyGen e do ElevenLabs permitem criar avatar e clonar voz de uma pessoa real para uso institucional, com a marca da instituição (white label)? O HeyGen documenta que, para avatar por foto, não confere nem guarda consentimento (é de quem envia); para o gêmeo digital por vídeo, exige gravação da própria pessoa. O ElevenLabs pode pedir verificação da voz.
- Os fornecedores usam as fotos e a voz para treinar modelos? Dá para desligar? Por quanto tempo guardam depois de apagarmos?
- Onde os dados ficam (país)? Rosto e voz são dado sensível e isso entra como transferência internacional (LGPD, arts. 33 a 36).
- A autorização dada neste termo cobre os fornecedores citados pelo nome? Se o fornecedor mudar, é preciso novo aceite?
- O que acontece com vídeos já publicados quando a pessoa retira a autorização? O termo diz que isso é combinado com a instituição; falta a regra.
- Há contrato de uso de imagem e voz com a apresentadora (remuneração, prazo, exclusividade)? O aceite na tela não substitui esse contrato.
- O Kairogen, usado nos testes pelo chat, tem as mesmas questões e não passa por esta tela.

O registro de privacidade deste recurso está em `docs/legal/registro-de-operacoes.md` (linha 22) e `docs/legal/pendencias.md` (seção 14, itens 7 e 10 a 13 para a geração).
