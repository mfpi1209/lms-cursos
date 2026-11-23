# Podcast em vídeo: proposta de desenho

Nota de 22/11/2026. Desenho, sem código. Base: `podcast-cursos/` e o código do estúdio.

## 1. Proposta

O roteiro de duas vozes (`podcast_script`: dois adultos com opinião, em torno de uma pergunta do público) segue igual, com revisão humana. A gravação passa a pedir ao ElevenLabs o tempo de cada fala. Para cada apresentador, o HeyGen gera uma faixa de vídeo com o áudio inteiro do episódio em que só a voz dele fica audível: duas câmeras sincronizadas, como num programa de mesa. O plano aberto vem de um banco de clipes mudos com os dois. Um editor novo, em ffmpeg, lê os tempos e corta: close de quem fala, reação de quem ouve, aberto em abertura, riso e virada. Entram título na TV, legenda, marca e o mix completo do áudio. Reaproveita roteiro, aprovação de gasto, upload de áudio ao HeyGen, visual sentado e composição.

## 2. O que vem do estudo do Flow e fica

- Câmeras fixas: um close por pessoa e um aberto (análise, Síntese "Câmeras"; kit M2).
- Close de quem fala em 70% a 85% do tempo; aberto em 10% a 20%, entradas de 3 a 15 s (kit M2).
- Reação de 1 a 3 s, uma a cada 20 s de fala; corte 0,3 a 1 s depois de o outro começar (kit M2).
- Quem fala gesticula, quem ouve fica parado (análise, "O que faz a conversa parecer real"; kit M4).
- Fala imperfeita, "hum" fora de quadro (kit M6); olhar no colega (kit M4).
- Fundo diferente por pessoa (análise, Síntese "Cenário").
- Pergunta na TV (até 4 palavras, 22 caracteres) e fecho que retoma a abertura (kit M7, M9).

## 3. O que muda ao trocar Kairogen por HeyGen e ElevenLabs

| No estudo | No estúdio | Consequência |
|---|---|---|
| Uma geração de fala por plano | Faixa mixada, partes de 2.000 caracteres, sem tempos (`media/podcast.ts`) | Falta o tempo de cada fala |
| Wan 3.0: clipe de até 15 s | HeyGen aceita `audio_asset_id`; [Create Video](https://developers.heygen.com/reference/create-video) não declara limite de duração | Sem fatiar a 11,5 s; limite interno `MAX_TAKE_WORDS` 300 |
| Gesto por prompt, níveis 2 a 4 | `motion_prompt` só nos motores avatar_iv e v, com sufixo de mãos paradas | Menos gesto; assimetria vem da edição |
| Banco de reações mudas | `avatar_video` exige áudio ([studio](https://developers.heygen.com/studio-videos)); mudo só em `cinematic_avatar` | Reação sai da faixa do ouvinte |
| Aberto de duas âncoras | `avatar_id` único; [Avatar Shots](https://developers.heygen.com/avatar-shots) aceita 1 a 3 looks | Aberto vira clipe de banco |
| Aviso de IA recomendado | Termo promete aviso; `mapa-mental-e-podcast.md` diz que o dono não quer | Divergência, §8 |

## 4. Os cinco problemas

**(a) Cenário com dois sentados.** Um visual sentado em close por apresentador (`buildSceneLookPrompt`, `SEATED_POSE_TEXT`), fundo próprio, tela cheia. Teste: mesa e microfone combinam entre os dois?

**(b) Áudio por fala com tempo.** O [diálogo com timestamps](https://elevenlabs.io/docs/api-reference/text-to-dialogue/convert-with-timestamps) existe (`POST /v1/text-to-dialogue/with-timestamps`). Devolve `audio_base64`, `voice_segments` (voz, início, fim, índice da entrada) e alinhamento por caractere. Limites: 2.000 caracteres recomendados, 10 vozes, 3 `previous_request_ids`. Alternativa oficial: fala a fala no [texto para fala com timestamps](https://elevenlabs.io/docs/api-reference/text-to-speech/convert-with-timestamps), com `previous_text`, `next_text` ou `previous_request_ids`; o adaptador já tem `synthesizeWithTimestamps`. Teste: os segmentos isolam interrupções (`[jumping in]`) sem vazar a outra voz? Fala a fala soa natural?

**(c) Aberto com os dois.** 2 a 3 clipes mudos de 10 a 15 s no Avatar Shots, TV lisa, título na edição (kit M9, rota B), usados em riso, pausa e abertura, nunca em fala longa. Alternativa: os dois em WebM transparente sobre o cenário; alfa em avatar por foto não está confirmado. Teste: parecem as pessoas dos closes?

**(d) Reações.** O ouvinte já está na própria faixa, em silêncio: a reação é uma janela de 1 a 3 s dela, com `motion_prompt` de escuta. Alternativa: `cinematic_avatar` mudo, ou MP3 de silêncio (a documentação não diz se vale). Teste: em 20 a 60 s de silêncio o avatar fica vivo, congela ou faz careta?

**(e) Montagem.** Editor novo, vizinho de `join.ts`, com lista de cortes calculada dos `voice_segments`; riso das marcas `[laughs]`; legenda do alinhamento (`captions.ts`). Alternativa no piloto: cortes à mão. Teste: o corte atrasado parece ao vivo? Há deriva em 5 min?

## 5. Os dois apresentadores

Um real e um fictício é o arranjo mais simples: o real vem do cadastro (foto, voz clonada, termo); o fictício é instrutor e voz do catálogo. Dois reais pedem dois cadastros e dois termos.

O termo (`2026-11-22-rascunho-1`) cobre apresentador digital em "vídeos e podcasts educacionais", envio a HeyGen e ElevenLabs e retirada com apagamento. Não cobre o que a pessoa "diz", contrato, pagamento nem vídeos já publicados.

Biografia: a primeira versão do prompt mandava B falar "da própria vida"; com pessoa real isso inventa história. As instruções novas do roteiro (`podcast_script@2026-11-22.2`, em implantação) já proíbem biografia para os dois apresentadores. Com pessoa real a regra fica mais dura: nunca usa primeira pessoa biográfica nem cita profissão, idade ou credencial fora do cadastro; exemplos usam "conheço gente que", sem fato. Ela aprova o episódio antes de publicar.

## 6. Custo e tempo (estimativas)

Bases: 15 caracteres por segundo; ElevenLabs US$ 0,08 por mil caracteres na [tabela da API](https://elevenlabs.io/pricing/api) (sem preço do diálogo; a tabela interna usa 0,30, daí a faixa); HeyGen US$ 0,0183 por segundo, medido (US$ 0,55 em 30 s). A [página do HeyGen](https://help.heygen.com/en/articles/10060327-heygen-api-pricing-subscriptions-explained) não traz tabela; buscas citam US$ 2,31 a 3 por minuto, até 2,7 vezes mais.

| Item (US$) | Curto, 75 s | Completo, 300 s |
|---|---|---|
| Áudio (1.125 e 4.500 caracteres) | 0,09 a 0,34 | 0,36 a 1,35 |
| Vídeo, duas faixas (2 x duração) | 2,75 | 11,00 |
| Refações, 30% | 0,83 | 3,30 |
| **Total** | **3,7** | **14,7** |
| Variante: só clipes de quem fala | 1,2 | 4,7 |

Banco de abertos, uma vez: 3 clipes de 12 s a US$ 0,12 por segundo (`pricing.ts`), cerca de US$ 4,3; buscas divergem. Tempo: não medido.

## 7. Piloto proposto

Episódio de 40 s, 12 falas, escrito à mão: abertura em plano aberto, uma interrupção, um riso, uma fala de 12 s, duas reações, fecho. Dois apresentadores: o apresentador real já cadastrado, com autorização (há cena-teste em `podcast-cursos/_trabalho/cena-teste-avatar-real/`), e um fictício.

Passos: (0) só áudio, cerca de US$ 0,05, conferindo os `voice_segments`; (1) duas faixas de 40 s e um aberto de 10 s, cerca de US$ 2,7; (2) três falas por clipe, para comparar. Teto: US$ 6. Montagem à mão.

Olhar: a boca fecha nos silêncios? Ouvinte parado sem careta por 15 a 25 s? O corte atrasado parece programa? A voz clonada funciona? A pessoa real aprova?

## 8. Etapas depois do piloto e decisões do dono

1. Duração "mini" de 900 a 1.350 caracteres (o menor hoje, "curto", tem 1.500 a 1.900).
2. Gravação com timestamps, guardando segmentos e encadeando partes.
3. Trabalho de vídeo com orçamento, aprovação e teto de 24 h.
4. Banco de abertos por dupla.
5. Editor de cortes, legenda e título; tela de aprovação.
6. Aviso de IA na composição, se a decisão abaixo for manter (o termo atual promete o aviso, `apresentador-real-proximo-passo.md`).

| Decisão | Sugestão |
|---|---|
| Aviso de IA no vídeo | O dono disse que não quer aviso. Para valer com pessoa real, o termo precisa de versão nova sem a promessa, revisada pelo jurídico; até lá, o termo assinado promete o aviso |
| Os dois apresentadores | Um real e um fictício |
| Método de vídeo | Duas faixas inteiras; decidir após o piloto |
| Teto por episódio | US$ 5 curto, US$ 20 completo |
| Formato | 16:9 primeiro |

## 9. Não foi possível confirmar

- Preço do diálogo com timestamps; se custa 0,4 crédito por caractere.
- Se `voice_segments` isolam falas sobrepostas.
- Voz clonada no Dialogue; `previous_text` por modelo (a página não diz).
- Limite de duração do vídeo de avatar; silêncio longo.
- Avatar HeyGen sem áudio: a documentação não diz.
- Dois avatares em uma cena `avatar_video`: não encontrei. Avatar Shots: sincronia labial e preço não descritos.
- Tabela oficial de preços do HeyGen; tempo de renderização; WebM com alfa em avatar por foto.
- O estudo não ouviu o áudio do Flow.

## 10. Módulo construído (22/11/2026)

O dono pediu o módulo completo de produção no estúdio. Ele existe e roda de ponta a ponta; **nenhuma chamada paga foi feita** para construí-lo nem para conferi-lo (testes com fornecedores falsos e dois ensaios sem custo no app).

### Como funciona, para quem usa

Aba **Podcast em vídeo** do curso (`/estudio/cursos/[id]/podcast-video`), em sete passos:

1. **Roteiro**: usa o roteiro aprovado do podcast do curso.
2. **Dupla e câmeras**: um instrutor da biblioteca para cada voz e o visual do close de cada um. Pessoa real só entra com a autorização registrada.
3. **Formato**: método de vídeo, plano aberto, espiadas em quem ouve, letreiro com a pergunta, aviso de IA e a opção **Ensaio sem custo**.
4. **Etapa 1, o áudio** (primeira aprovação de gasto): grava a conversa com o tempo de cada fala.
5. **Prévia e etapa 2, o vídeo** (segunda aprovação): mostra a prévia de montagem (som de verdade, cartões no lugar dos apresentadores), o plano de cortes com as medidas ao lado das metas do estudo e o valor exato do vídeo.
6. **Andamento**: fase em palavras simples, cancelar e retomar.
7. **Episódio pronto**: vídeo, legenda, baixar, custo real e **remontar com outros cortes sem custo**.

### Decisões de desenho

- **Duas aprovações de gasto**, uma por etapa paga. O vídeo só é gerado depois de o autor ver a prévia e o valor exato. O gasto entra no teto de 24 h de mídia.
- **O plano de cortes decide as tomadas.** No método "duas faixas inteiras" cada apresentador cobre o episódio todo; no método "só o que vai ao ar" são geradas apenas as janelas em que cada um aparece. O editor é o mesmo.
- **Plano aberto**: tela dividida com os dois closes (sem custo, com sincronia labial) é o padrão. O clipe mudo da dupla (`cinematic_avatar` com os dois visuais) existe como opção paga e experimental.
- **Aviso de IA**: fica ligado à força quando há pessoa real, porque o termo assinado promete o aviso. Com dois apresentadores fictícios, o autor escolhe (desligado por padrão). A regra está numa função só (`podcastVideoRequiresAiNotice`), para mudar quando o termo mudar.
- **Nunca pagar duas vezes**: a resposta paga do áudio é guardada antes de ser interpretada; o id de cada vídeo pedido é anotado na hora; partes, tomadas e clipes já gerados são reaproveitados pela chave.

### Onde está no código

| Peça | Arquivo |
|---|---|
| Plano de cortes, tomadas e orçamento (puro) | `packages/course-schema/src/podcast-video.ts` |
| Diálogo com tempos, chaves, pedido do clipe da dupla | `packages/media/src/podcast-video.ts`, `elevenlabs.ts` (`textToDialogueWithTimestampsRaw`) |
| Editor em ffmpeg (mestre, áudio por tomada, montagem, cartões) | `packages/media/src/compose/podcast-video.ts` |
| Tabela e repositório | `packages/db/src/schema/podcast-video.ts`, `repositories/podcast-video.ts`, migração `0031_podcast_em_video` |
| Worker (etapas áudio, vídeo, remontagem; consulta ao HeyGen) | `apps/worker/src/podcast-video.ts` |
| Rotas e regras do servidor | `apps/web/src/server/podcast-video.ts`, `apps/web/src/app/api/courses/[courseId]/podcast-video/` |
| Tela | `apps/web/src/components/studio/podcast-video/` |

### O que foi medido sem gastar

Ensaio no app com o roteiro do piloto (12 falas, 780 caracteres), Tatyanne e Marina, tela dividida:

| Medida | Resultado |
|---|---|
| Duração do episódio | 56 s |
| Planos | 13 (mediana 3,5 s; o mais longo 10,6 s) |
| Close de quem fala | 74% (meta 70% a 85%) |
| Plano aberto | 15% (meta 10% a 20%) |
| Imagem a gerar, duas faixas inteiras | 112 s |
| Imagem a gerar, só o que vai ao ar | 83 s em 7 tomadas |
| Tempo de montagem (1080p) | poucos segundos; 300 s com 60 planos montam em cerca de 10 s com imagem sintética |

Orçamento que o app mostrou para o mesmo roteiro em modo real: áudio US$ 0,23 e vídeo cerca de US$ 1,87 (duas faixas). A tabela de preços usa US$ 0,30 por mil caracteres e US$ 0,0167 por segundo; o medido foi 0,4 crédito por caractere e US$ 0,0183 por segundo, então o áudio real deve sair mais barato e o vídeo um pouco mais caro.

Com tela dividida, "só o que vai ao ar" economiza pouco (26% neste roteiro), porque o aberto pede imagem dos dois. A economia cresce sem plano aberto ou com o clipe da dupla.

### O que só o piloto pago responde

Continuam em aberto os itens da seção 9: se os trechos de voz isolam cada fala (inclusive na interrupção), se a voz clonada funciona no diálogo, se o avatar fica natural em silêncio longo, o limite de duração de uma tomada, a qualidade do clipe da dupla, e o tempo de geração no HeyGen. O piloto agora roda pelo próprio app, no curso "Piloto do podcast em vídeo (pode apagar)", com o roteiro em `podcast-cursos/_trabalho/piloto-video/roteiro-piloto-40s.json`.

### Fora deste módulo

- **Entregar o episódio ao aluno.** O vídeo fica no estúdio (assistir e baixar). Publicar na página do curso mexe em `extras.podcast` e na publicação, que são de outra frente.
- **Visual sentado em close de cada apresentador.** O módulo usa os visuais que já existem na biblioteca; gerar um visual novo é da frente do apresentador real.
- **Título na TV do cenário** (kit M9): o letreiro entra por cima da imagem.

## 11. Piloto pago, etapa 1: o áudio (23/11/2026)

Aprovado pelo dono no chat ("Sim", só o áudio, até US$ 0,23). Rodou pelo próprio app, no curso do piloto, com Tatyanne (pessoa real, voz clonada) na Voz 1 e Marina (voz Ana Dias) na Voz 2, duas faixas inteiras e tela dividida. Produção `pvid_xtloypg4wmfym67q`.

| Medida | Resultado |
|---|---|
| Custo cobrado pelo app | US$ 0,23 (780 caracteres pela tabela de US$ 0,30 por mil) |
| Créditos do ElevenLabs | 312 (0,4 por caractere, como no piloto de escuta) |
| Tempo da aprovação até a prévia pronta | cerca de 22 s (um pedido só) |
| Duração do episódio | 59 s (a estimativa era 52 s) |
| Trechos de voz devolvidos | 12 de 12, um por fala, na ordem, com a voz certa em cada um |
| Divisas entre falas | as 11 caem no fim de uma pausa de 0,14 s a 0,36 s do áudio |
| Interrupção (fala 6 para a 7) | sem sobreposição: a fala cortada termina, há 0,14 s de pausa e a outra entra |
| Volume do áudio-mestre | uniforme (variação de 4,6 LU, pico em -1,8 dB) |
| Plano de cortes | 13 planos, close de quem fala 75%, aberto 14%, nenhuma espiada (episódio curto) |
| Orçamento exato do vídeo | US$ 1,97 (118 s de imagem, duas faixas) |

O que isto responde da seção 9:

- **Os trechos de voz isolam cada fala.** Sim, inclusive na interrupção. O modelo não sobrepõe as vozes: quem interrompe entra depois de uma pausa curta. Dá para cortar o áudio de cada apresentador pela divisa sem vazar a voz do outro.
- **A voz clonada funciona no diálogo.** O pedido foi aceito e o trecho veio com a voz dela. Se soa como ela e se a conversa ficou natural, só o dono julga ouvindo a prévia.

Continua em aberto, para a etapa 2 (vídeo, US$ 1,97, ainda não aprovada): avatar em silêncio longo, limite de duração de uma tomada, tempo de geração no HeyGen. O clipe da dupla não entra neste piloto (tela dividida).

Arquivos do teste em `podcast-cursos/_trabalho/piloto-video/`: `piloto-previa-montagem.mp4` (som de verdade, cartões no lugar dos apresentadores), `piloto-audio-mestre.mp3` e `piloto-parte-bruta.mp3`.

### Decisão do dono depois da etapa 1: visual sentado antes do vídeo

Antes de aprovar o vídeo, o dono perguntou se o HeyGen entregaria duas pessoas sentadas conversando, como no Flow. Não entregaria com o que existe hoje:

- os visuais dos dois apresentadores do piloto são todos em pé, no Estúdio jovem 7 (ver `podcast-cursos/_trabalho/piloto-video/visuais-disponiveis.jpg`);
- o HeyGen gera um apresentador por vez; não gera duas pessoas falando na mesma imagem. O plano aberto do módulo é a tela dividida ou o clipe mudo da dupla;
- o que já é do Flow é o ritmo dos cortes.

Resposta do dono (23/11/2026): **"Visual sentado igual flow"**. A etapa de vídeo (US$ 1,97) não foi aprovada e a produção fica parada na revisão. Primeiro vem um visual sentado à mesa de podcast para cada apresentador, que é da frente do apresentador real; o pedido está na nota `pedido-visual-sentado-podcast.md` da pasta de notas das sessões. Com os visuais prontos, a produção parada é descartada, escolhem-se os visuais novos e o áudio já gravado é reaproveitado sem custo.

A decisão entre "duas faixas inteiras" e "só o que vai ao ar" continua em aberto: só faz sentido depois de ver o primeiro vídeo.
