# Plano: modo reels

## 1. O que é e para que serve

**Proposta: reels de revisão.** Uma fila vertical de trechos de vídeo de 20 a 60 segundos, tirados dos cursos que o aluno já começou. Cada trecho tem o botão "Abrir na aula". Serve para relembrar e retomar, não para fazer a aula.

Por que esta: os vídeos já existem, o aluno conhece o apresentador, e revisar é o uso em que deslizar atrapalha menos.

| Descartada | Motivo |
|---|---|
| Descoberta de cursos | Útil, mas é marketing; fica para a etapa 4 |
| Reels como a aula | A aula é um grafo com decisões e consequências, não uma lista linear |

## 2. Como as referências fazem (só o que tem fonte)

- Encaixe: `scroll-snap-type` no contêiner e `scroll-snap-stop: always` em cada item impedem que um arremesso pule vídeos ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/scroll-snap-stop)).
- `overscroll-behavior` contém a rolagem e evita o puxar para atualizar ([MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/overscroll-behavior)).
- Tocar o vídeo visível e pausar os outros: `IntersectionObserver` ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API)).
- Autoplay: o Chrome sempre permite com som desligado e permite com som após interação do usuário ([Chrome](https://developer.chrome.com/blog/autoplay)). No iPhone, é preciso `playsinline` ([WebKit](https://webkit.org/blog/6784/new-video-policies-for-ios/)).
- Zona segura de 9:16 (topo 14%, base 35%, lados 6%): só em site que cita a Meta ([exemplo](https://www.jem.social/blog/instagram-reels-safe-zone)). Ponto de partida.
- Botões laterais, barra, pausa ao tocar, pré-carga e legendas dos apps: sem fonte lida. Não afirmo.

## 3. O que muda por ser curso

- **Decisões:** não são vídeo. Na v1 viram um cartão com a pergunta e o botão "Responder na aula", que leva à cena. Responder no reels mexeria na tentativa; fica fora.
- **Ordem:** dentro de um curso, a ordem das cenas; entre cursos, mistura.
- **Progresso:** assistir reels não conclui aula, não emite certificado e não mexe na porcentagem. Só a aula completa conta.
- **Deslizar sem aprender:** após cada trecho, uma pergunta de recordação opcional de um toque; ao fim de 5 trechos, uma pausa com resumo.
- **Pesquisa:** uma meta-análise (71 estudos, 98 mil pessoas) liga o uso de vídeo curto a pior atenção e controle inibitório, mas é correlacional e o efeito se associa mais ao uso viciante que ao tempo ([PubMed](https://pubmed.ncbi.nlm.nih.gov/41231585/)). Uma revisão sobre TikTok no ensino superior relata engajamento, mas vi só o resumo ([revisão](https://www.tandfonline.com/doi/full/10.1080/10494820.2025.2564736)). Sustenta: cautela com rolagem sem fim. Não sustenta: que reels ensine mais que a aula.

## 4. Desenho

- **Tela:** um vídeo por tela, curso e aula no topo, barra fina de progresso.
- **Gestos:** deslizar para cima avança, para baixo volta; tocar pausa e retoma.
- **Lateral direita:** gostei, não gostei (do outro agente), salvar, legendas.
- **Embaixo:** título do trecho e "Abrir na aula" (usa a navegação por cena existente).
- **Som:** começa ligado após o toque que abriu o modo (há gesto); se bloquear, "Toque para assistir".
- **Computador:** coluna central em 9:16; setas cima e baixo trocam de trecho, espaço pausa, M muda o som, C as legendas, Esc sai. Roda do mouse com encaixe.
- **Formato:** trecho 16:9 em tela em pé fica com faixa preta (`object-contain`), com título e legendas na faixa de baixo; corte central some com o apresentador (`presenterPlacement`). Depois: gerar 9:16 (esquema e HeyGen já aceitam).

## 5. Acessibilidade e bem-estar

- Legendas: ligadas por padrão no reels; o botão e a preferência salva continuam.
- `prefers-reduced-motion`: sem animação de transição; troca instantânea e sem autoplay (o aluno toca para iniciar). Ver [WCAG 2.2.2](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html).
- Teclado: botões nativos com nome e atalhos listados.
- Leitor de tela: região `aria-live` anuncia "Trecho 3 de 8"; botões com `aria-pressed`.
- **Posição: sem rolagem infinita.** Fila finita de 8 trechos, pausa a cada 5, fim com "Voltar à aula" e "Mais 8".

## 6. O que existe e o que falta

Existe, lido:
- `apps/web/src/components/player/immersive/use-scene-video.ts`: estado do vídeo, legendas, volume, bloqueio de `play()`.
- `apps/web/src/components/player/video-scene.tsx`: legendas `.vtt` ou texto distribuído, preferência salva, `prefersReducedMotion()`.
- `apps/web/src/components/player/immersive/video-prefetch.tsx`: pré-carga de até 5 vídeos (função `upcomingVideoAssetIds`, baseada no grafo da aula).
- `apps/web/src/components/player/navigation/use-lesson-nav.ts` e `lesson-map.tsx`: ir a uma cena; só `ArrowLeft` e `Enter`.
- `packages/course-schema/src/course.ts` (`aspectRatio`: 16:9, 9:16, 1:1) e `packages/media/src/heygen.ts`.

Falta:
- Nenhum `IntersectionObserver` no player. Há `scroll-snap` só horizontal (`apps/web/src/app/globals.css`).
- Nenhum lugar que liste trechos de vários cursos; a fila e a rota.
- Gostei, não gostei e salvar não existem.
- Escolha dos trechos: não há marcação de trecho de revisão.

## 7. Etapas e decisões

1. Fila de um curso só, vídeos 16:9 com faixa, encaixe, autoplay, legendas, "Abrir na aula".
2. Atalhos de teclado, pausa a cada 5, fim da fila, leitor de tela.
3. Gostei, não gostei e salvar; cartão de decisão; pergunta de recordação.
4. Vários cursos e entrada na descoberta; vídeos 9:16.

| Decisão do dono | Sugestão |
|---|---|
| Objetivo principal | Revisão |
| Entra no cálculo de progresso? | Não |
| Tamanho da fila e pausa | 8 e 5 |
| Responder decisão dentro do reels | Não na v1 |
| Gerar versão 9:16 | Só depois de medir o uso |

## 8. Não confirmado

- Funcionamento de TikTok, Reels e Shorts: não li documentação oficial deles.
- Zona segura da Meta: só fontes secundárias.
- Autoplay mudo no Modo de Pouca Energia do iPhone.
- Revisões sobre aprendizagem: só resumos; nenhuma sobre EaD no Brasil.
- Desempenho de vários vídeos no celular: sem teste.
