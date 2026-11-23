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
