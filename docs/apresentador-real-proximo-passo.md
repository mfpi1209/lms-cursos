# Apresentador real: o que existe e o que falta para gerar

Nota de 22/11/2026. Origem: podcast em vídeo dos cursos com apresentadores gerados por IA (`podcast-cursos/`), em que uma apresentadora é uma pessoa real que autorizou o uso do rosto e da voz.

## O que existe (incremento "só captura")

Duas páginas no estúdio, dentro de Modelos:

- **Criar:** `/estudio/modelos/apresentadores/novo`. Um painel só: nome, de 3 a 6 fotos (arquivo ou câmera), amostra de voz (microfone ou arquivo), termo de autorização e "Salvar". Ao salvar, vai para a lista.
- **Existentes:** `/estudio/modelos/apresentadores`. Cada apresentador com as fotos, a voz, quem autorizou, o estado **aguardando geração** e "Excluir".

O índice `/estudio/modelos` tem os atalhos "Novo apresentador real" e "Apresentadores reais".

Nada aqui chama HeyGen ou ElevenLabs e nada é cobrado. A trava `ALLOW_PAID_PROVIDERS` e os tetos de gasto não foram tocados.

| Peça | Onde |
| --- | --- |
| Páginas | `apps/web/src/app/(studio)/estudio/modelos/apresentadores/` (lista) e `.../apresentadores/novo/` (criar); componentes em `apps/web/src/components/studio/library/presenter-capture.tsx` |
| Rotas | `GET/POST /api/library/presenter-captures`, `DELETE /api/library/presenter-captures/:id` (só `admin` e `author`) |
| Conferências e gravação | `apps/web/src/server/presenter-capture.ts`; medição com ffmpeg em `apps/web/src/server/media-probe.ts` |
| Banco | tabela `presenter_captures` (migration `0026_apresentador_real`), repositório `packages/db/src/repositories/presenter-captures.ts` |
| Arquivos | `assets` com `metadata.presenterCapture`, em `<workspace>/presenter-captures/<id>/` no storage |
| Termo | `apps/web/src/lib/legal/presenter-consent.ts` (versão `2026-11-22-rascunho-1`) |

Regras conferidas no servidor:

- **Autorização primeiro.** Sem o aceite, ou com aceite sobre uma versão do termo que não é a atual, nada é aberto nem guardado. Fica gravado: quem autorizou (nome completo), quando, a versão e o sha256 do texto, se foi a própria pessoa ou um registro em nome dela, e a conta que registrou.
- **Fotos:** JPEG, PNG ou WebP pelos primeiros bytes; até 5 MB cada (o menor entre o limite de imagem do estúdio e o da imagem de referência do HeyGen em base64); lado menor de pelo menos 480 px; de 3 a 6; poses sem repetir; fotos diferentes entre si. O navegador reduz para 2048 px e regrava em JPEG antes de enviar (sai sem os metadados da câmera).
- **Voz:** MP3, WAV, OGG, M4A ou a gravação do navegador (WebM); até 10 MB; só áudio; de 10 s a 2 min, com a duração medida no servidor decodificando o arquivo.
- **Acesso:** fotos e voz são lidas só por quem edita (`admin`, `author`), sem cache; aluno e revisor recebem 404. Não aparecem na biblioteca de mídia nem na lista de fundos.
- **Exclusão:** apaga os arquivos do storage, depois a captura, a autorização e os registros dos arquivos. Sobra uma linha de auditoria sem nome (`presenter_capture.delete`).

## O que falta para gerar o avatar e a voz

Nada disto foi implementado. A coluna `presenter_captures.generation` e os estados `generating`, `ready` e `failed` já existem para receber este passo.

1. **Avatar no HeyGen a partir das fotos.** O adaptador de hoje (`packages/media/src/heygen-looks.ts`) cria personagem só por texto (`createCharacterFromPrompt`) e gera ângulos a partir de um visual existente, com até `MAX_REFERENCE_IMAGES = 3` imagens de referência de até 5 MB em base64, usadas hoje para o cenário. Falta um método que crie o personagem a partir das fotos da pessoa. A captura guarda até 6 fotos e a referência aceita 3: escolher quais vão (sugestão: frente, três quartos e um perfil) ou usar o fluxo de avatar por fotos do HeyGen, se a API o oferecer. Conferir na documentação atual qual é o caminho e se ele tem etapa própria de consentimento (o comentário do adaptador registra que a criação por texto não tem).
2. **Clonagem de voz no ElevenLabs.** `packages/media/src/elevenlabs.ts` sintetiza, lista vozes e adiciona voz da biblioteca pública; não tem método de clonagem. Falta `cloneVoice` (envio da amostra, nome, retorno do `voice_id`) e `deleteVoice`. Conferir na documentação atual o endpoint, os formatos aceitos (a gravação do navegador é WebM/Opus; pode ser preciso converter para MP3 ou WAV com o ffmpeg que já está no servidor), o plano exigido e se há verificação de que a voz é de quem a envia.
3. **Orçamento e aprovação.** Seguir o padrão do "Novo instrutor": orçamento sem chamar fornecedor, "Aprovar e gerar", estado gravado a cada passo para retomar sem pagar de novo, modo de simulação. Somar ao teto de 24 h (`docs/gasto-seguro-e-orcamento.md`). Preço da clonagem e do avatar por fotos: desconhecido hoje.
4. **Resultado na biblioteca.** Ao terminar, criar o modelo de instrutor (`library_templates`, tipo `presenter`) e o kit, guardando a chave em `generation.presenterKey`. Faltam na captura, e podem ser pedidos nesse momento: papel no letreiro, pronome e estúdio.
5. **Exclusão no fornecedor.** `deleteCapture` já recusa apagar uma captura que tenha avatar ou voz criados lá fora. O passo de geração precisa trazer junto a exclusão no HeyGen e no ElevenLabs, senão a pessoa retira a autorização e o rosto ou a voz clonada continuam no fornecedor.
6. **Aviso de IA no vídeo final.** Regra do projeto: o vídeo leva aviso de apresentadores gerados por IA. Não encontrei esse aviso no pipeline de composição nem no player; precisa existir antes do primeiro vídeo com apresentador real.
7. **Guarda por id nas rotas de fundo e cenário.** As listas não mostram as fotos de captura, mas as rotas que recebem um `assetId` escolhido pelo editor (`media-jobs` com `backgroundAssetId`, `media/looks` com `sceneryAssetId`) não recusam um asset de captura informado à mão. Recusar ali antes de ligar a geração real.

## Dúvidas em aberto

Decisões do usuário, com o padrão adotado por enquanto:

| Decisão | Padrão adotado |
| --- | --- |
| Texto do termo de autorização | Rascunho escrito por mim, versão `2026-11-22-rascunho-1`, sem revisão jurídica |
| Quem pode cadastrar outra pessoa | Qualquer `admin` ou `author` do workspace, marcando "registro em nome dela, com autorização"; a tela não pede prova da autorização (documento assinado, gravação) |
| Prazo de guarda das fotos e da voz | Sem prazo: ficam até alguém excluir pela tela. Não há rotina de retenção |
| Quem pode excluir | Qualquer `admin` ou `author`, não só quem registrou |
| Idade | O termo declara 18 anos ou mais; a tela não confere |

Para confirmar com fornecedores e jurídico:

- Os termos do HeyGen e do ElevenLabs permitem criar avatar e clonar voz de uma pessoa real para uso institucional, com a marca da instituição (white label)? Exigem consentimento em formato próprio, por exemplo um vídeo ou uma frase lida pela pessoa?
- Os fornecedores usam as fotos e a voz para treinar modelos? Dá para desligar? Por quanto tempo guardam depois de apagarmos?
- Onde os dados ficam (país)? Rosto e voz são dado sensível e isso entra como transferência internacional (LGPD, arts. 33 a 36).
- A autorização dada neste termo cobre os fornecedores citados pelo nome? Se o fornecedor mudar, é preciso novo aceite?
- O que acontece com vídeos já publicados quando a pessoa retira a autorização? O termo diz que isso é combinado com a instituição; falta a regra.
- Há contrato de uso de imagem e voz com a apresentadora (remuneração, prazo, exclusividade)? O aceite na tela não substitui esse contrato.
- O Kairogen, usado nos testes pelo chat, tem as mesmas questões e não passa por esta tela.

O registro de privacidade deste recurso está em `docs/legal/registro-de-operacoes.md` (linha 22) e `docs/legal/pendencias.md` (seção 14).
