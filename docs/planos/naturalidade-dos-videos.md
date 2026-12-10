# Plano: naturalidade dos vídeos (feedback de aluno, dez/2026)

> Análise do feedback de um aluno sobre as videoaulas com apresentador de IA e o plano de correção em três frentes: **motor** (como o vídeo é gerado e montado), **estúdio** (o que o autor controla e vê) e **vídeos** (o que já está publicado).
> Papéis conforme [docs/governanca-agentes.md](../governanca-agentes.md). Versão 1 · 2026-12-09.

---

## 1. O feedback em uma frase

O formato funciona (vídeos curtos, 3 tópicos que acendem, enquadramento, perguntas). O que incomoda é a **naturalidade do apresentador**: fala corrida e sem pausas, movimento robotizado e um sorriso automático que aparece até em falas sérias.

### O que preservar (o aluno elogiou; nenhuma mudança deste plano pode piorar)

| Elogio | O que produz isso no motor |
|---|---|
| Informação em 3 tópicos que acendem conforme a fala | Painel `presenter_panel`: tópicos com as palavras-chave da fala, acesos no momento em que são ditas |
| Enquadramento dos apresentadores | Câmera única por padrão, enquadramento nativo, punch-in leve nas emendas |
| Perguntas de múltipla escolha | Cenas de decisão com chamada no fim do vídeo anterior |
| Vídeos de menos de 1 minuto, 5 a 6 por aula | Limite de palavras por fala e de cenas por aula |

---

## 2. Diagnóstico: cada queixa e a sua causa no código

| Queixa | Causa encontrada | Onde | Gravado no clipe pago? |
|---|---|---|---|
| **"Uma informação emenda na outra"** | A pausa entre um plano e o próximo era de 0,2 s depois de fim de frase e 0,15 s no meio da frase, curta de propósito para esconder o "travamento" no corte | `packages/media/src/compose/join.ts` (`JOIN.pauseSentence`, `pauseMid`) | **Não.** É montagem local (ffmpeg) |
| | A regra de escrita da IA pedia "frases que emendam uma na outra" | `packages/ai/src/prompts.ts` (escrever para ser falado) | Não. Afeta o texto das próximas aulas |
| | Voz com estabilidade 0,35 (mais expressiva e menos regular) | `packages/media/src/scene.ts` (`ELEVENLABS_STABILITY`) | **Sim.** Muda só regerando a voz |
| | O alvo de ritmo do avaliador é 2,2 a 2,9 palavras/s, e o aluno achou rápido mesmo dentro dele | `packages/ai/src/evaluation.ts` (`PACE_TARGET`) | Não |
| **Movimento robotizado** | Expressividade do avatar "alta" por padrão | `packages/course-schema/src/course.ts` (`expressiveness`) | **Sim** |
| | Estilo de gestos "natural" pede um gesto em todo plano explicativo | `DirectionStyle.gestures` | **Sim** |
| **Sorriso automático, a cada poucos segundos** | O gesto pedido ao avatar dura uns 10 s e se repete em loop; 5 dos 15 gestos do catálogo tinham sorriso, inclusive os de explicação | `packages/course-schema/src/direction.ts` (`SAFE_GESTURES`) e o sufixo de movimento em `packages/media/src/heygen.ts` | **Sim** |
| | O avaliador de vídeo procura gesto repetido, mas não cobra expressão coerente com a fala | `SYSTEM_VIDEO_EVALUATOR` | Não |

**Consequência prática:** o ritmo entre os planos pode ser corrigido nos vídeos já publicados **sem custo**, remontando a partir dos clipes pagos. Sorriso, movimento e voz só mudam **regerando**, o que é pago.

---

## 3. Frente 1: motor

### 3.1 Já feito (local, sem commit, testes passando)

| # | Mudança | Quem fez · quem revisa |
|---|---|---|
| M1 | Pausa entre planos: **0,35 s** depois de fim de frase e **0,2 s** no meio (eram 0,2 e 0,15). Teto: o respiro do plano que entra fica abaixo de 0,25 s, para a imagem não parecer parada. Só age nas emendas entre clipes; dentro de um clipe contínuo o ritmo é o da voz | Opus · **Fable: aprovado** |
| M2 | Regra de escrita: uma ideia por frase, ponto final entre ideias (o ponto vira pausa na voz). Versão das instruções `2026-12-09.1` | Opus · Fable: aprovado |
| M3 | Gestos sem sorriso fora de boas-vindas e retorno positivo; regra na IA diretora (versão `2026-12-09.1`); estilo "gestos naturais" pede movimento sutil, sem exigir as mãos; editor e importador atualizados | Opus · Fable: aprovado com ajuste (versões e linha de estilo corrigidas) |
| M5 | Expressividade **média** nos cursos criados pelo estúdio (os existentes mantêm o salvo) | Opus · Fable: aprovado |
| M5b | Corte do pedido de movimento: quando o gesto é longo, encurta o gesto e preserva a variação da refação (antes, uma refação podia sair idêntica e paga) | Opus · teste novo; achado do Fable |

### 3.1.1 Retirado do lote depois da revisão do Fable

| # | O que era | Por que saiu | Próximo passo |
|---|---|---|---|
| M4 | Sufixo "movimento sutil, rosto neutro" em todo pedido ao avatar | Sem espaço no campo: cortava a instrução "mãos juntas" das câmeras de lado, que evita relógio inventado | O efeito vem dos gestos novos (M3) e da expressividade média (M5) |
| M6 | Voz com estabilidade 0,5 (era 0,35) | **Armadilha de custo:** a estabilidade entra nas chaves dos clipes pagos. Depois do deploy, editar um plano de uma cena pronta mostraria no orçamento "reaproveita N planos, paga 1", e o worker regravaria a cena inteira. E estabilidade não controla velocidade | Vira decisão do Marcelo dentro do E2 ("Ritmo da fala" por curso, com aviso de custo) ou estabilidade fixa por cena (cena já gerada mantém a dela) |

### 3.2 Próximos passos

| # | O que | Quem | Critério de pronto | Custo |
|---|---|---|---|---|
| M7 | **Avaliador cobra expressão coerente (feito, aguardando aprovação):** postura cobra sorriso só em boas-vindas e elogio (`EVALUATION_INSTRUCTIONS_VERSION 2026-12-10.1`); achado determinístico pelo gesto ENVIADO na gravação (tomadas do job; avatar_iii sem gesto): fala séria = média e postura até 3; explicação = um achado baixo por cena, sem teto; sem o job, julga pelo rascunho sem teto; rascunho já corrigido = "vídeo desatualizado" sem ação; ação grátis "Abrir a aula" | Opus · Fable (aprovado com ajustes, aplicados) | Testes de tomada fundida, avatar_iii, rascunho corrigido, dedupe e limite |
| M8 | **Recalibrar o alvo de ritmo:** medir palavras/s dos vídeos já gerados (legendas) e propor um novo alvo (hipótese: 2,0 a 2,6) | Haiku mede · Opus propõe · Fable revisa | Distribuição por curso; alvo novo justificado com os números | Zero (legendas locais) |
| M9 | **Validador de direção (feito):** aviso `SMILE_OUT_OF_CONTEXT` na IA diretora quando o gesto tem sorriso numa fala séria, e troca automática pelo gesto neutro (`neutralizeSmiles`) na proposta; o aviso no storyboard já está feito (E4). Feito: `neutralizeDirectionSmiles` troca o gesto e avisa antes de salvar a proposta; dois planos seguidos trocados recebem gestos neutros diferentes (`neutralGestureFor` com os vizinhos, também na troca do estúdio) | Sonnet · Opus | Teste; proposta da diretora sem sorriso em fala séria |
| M10 | **Pausa dentro do plano:** verificar na documentação da ElevenLabs se o modelo de voz em uso aceita marcação de pausa ou velocidade; hoje o `eleven_v4` só recebe estabilidade e similaridade | Sonnet pesquisa · Opus decide | Resposta documentada com fonte | Zero |
| M11 | **Piloto de motor e gesto:** comparar, numa cena curta, expressividade baixa × média e gestos "mínimos" × "naturais" | Opus monta · Marcelo aprova o gasto · aluno(s) avaliam | 4 versões da mesma cena, vistas lado a lado | **Pago** (poucas cenas; orçamento antes) |
| M13 | **Expressividade nos cursos importados:** o importador ainda cria com "alta". Mudar exige preservar a expressividade do rascunho ao reimportar, senão um curso existente troca de alta para média e todos os vídeos dele ficam desatualizados (pago) | Opus · Fable | Teste: reimportar curso existente não muda a impressão da apresentação | Zero |
| M12 | **Padrão do estilo de gestos:** se o piloto confirmar, "mínimos" vira o padrão dos cursos novos | Opus · Fable | Decisão registrada em `docs/decisions.md` | Zero |

---

## 4. Frente 2: estúdio

| # | O que | Quem | Critério de pronto |
|---|---|---|---|
| E1 | **Controle de expressividade em Apresentação:** o campo existe no curso, mas não aparece na tela. Mostrar baixa / média / alta com uma frase do efeito de cada uma | Sonnet · Opus | Visível e salvo; teste de tela |
| E2 | **"Ritmo da fala" por curso** (calmo / normal), que ajusta pausas e estabilidade da voz | Opus desenha · Fable revisa (muda hash e custo) · Sonnet implementa | Decisão sobre o hash: trocar o ritmo não pode marcar o curso inteiro para refazer sem aviso |
| E3 | **Remontar sem custo (feito, PR #13):** cartão no painel do curso e botão no ajuste fino da cena. Cada cena vira um pedido de ajuste `remount` (montagem local, custo 0); a direção do rascunho e a marca de desatualizado não mudam; cena editada depois do vídeo fica de fora (regra `remountProblem`); o disjuntor de falhas não conta nem pausa remontagens | Opus · Fable (aprovado com ajustes, aplicados) | Testes de cena editada, corte guardado e transcrição; custo 0 conferido pelo revisor |
| E3b | **Folga da remontagem em lote:** a remontagem divide as vagas da fila com a produção paga (3 por curso, 5 no total), e o pedido parado há 10 min volta para a fila sem renovar durante a montagem. Dar vaga própria ao ajuste e renovar o pedido durante a montagem; marcar a versão do motor em `media.adjust` para não remontar o que já está em dia | Opus · Fable | Curso grande remontado sem segurar a produção paga nem montar duas vezes |
| E4 | **Aviso no storyboard (feito, PR #14):** selo "sorriso fora de hora" no painel de direção da cena, aviso com "Trocar por gesto neutro" e sugestão no campo de gesto do plano. Regra `smileOffTone` no schema: sorriso em fala de erro, risco ou alerta = aviso forte; em explicação comum = aviso leve; boas-vindas e elogio = sem aviso. Só planos com a apresentadora à vista. Cobre a parte do estúdio de M9; o aviso na IA diretora (`SMILE_OUT_OF_CONTEXT`) segue em M9 | Opus | Testes da regra (schema) e do aviso/troca (estúdio) |
| E5 | **Ritmo na prévia:** mostrar palavras/s de cada vídeo e sinalizar o que passa do alvo (usa M8) | Sonnet · Opus | Indicador por cena na prévia e na lista de verificação de publicação |

---

## 5. Frente 3: vídeos já publicados

| # | O que | Quem | Custo |
|---|---|---|---|
| V1 | **Prioridade por audiência:** listar cursos publicados pela tela de Acompanhamento (matrículas ativas e alunos estudando) e começar pelos mais vistos, incluindo o curso que o aluno avaliou | Haiku levanta · Opus ordena | Zero |
| V2 | **Remontagem sem custo (depende de E3):** aplicar as pausas novas a todas as cenas dirigidas dos cursos priorizados | Opus executa · Haiku confere amostra | Zero (ffmpeg local) |
| V3 | **Piloto pago de regravação:** uma aula do curso avaliado (5 a 6 vídeos) com voz 0,5, gestos novos e a expressividade vencedora do M11. Mostrar antes e depois ao aluno que deu o feedback | Opus prepara o orçamento · **Marcelo aprova** · aluno avalia | **Pago** (orçamento do estúdio antes de gerar) |
| V4 | **Regravação em lote:** só se o piloto melhorar de forma clara, curso a curso, na ordem do V1, cada lote com orçamento aprovado | Opus · Marcelo | **Pago**, por lote |

**Regra:** nenhuma regravação sem orçamento aprovado. Remontagem (V2) e regravação (V3, V4) são decisões separadas: a primeira não gasta, a segunda gasta.

---

## 6. Ordem de execução

```
Semana 1   M1–M5b aprovação do Marcelo → PR → deploy        M7, M8, M9, M10 em paralelo (custo zero)
Semana 2   E3 remontar sem custo (pronto) → V1 prioridade → V2 remontagem dos mais vistos pelo cartão do curso
           E1 expressividade na tela
Semana 3   M11 piloto pago (aprovado) → M12 decisão → V3 piloto de uma aula com o aluno
Semana 4+  E2, E4, E5 · V4 lotes de regravação, se o piloto confirmar
```

## 7. Como saber que melhorou

| Medida | Hoje | Meta | Como medir |
|---|---|---|---|
| Pausa entre planos (fim de frase) | 0,2 s | 0,35 s | Teste de montagem (`join.test.ts`) e amostra de vídeos remontados |
| Ritmo médio de fala | a medir (M8) | dentro do alvo recalibrado em 90% das cenas | Legendas dos vídeos |
| Planos com sorriso em fala séria | a medir | zero nos vídeos novos | Validador de direção (M9) e avaliador de vídeo (M7) |
| Percepção do aluno | feedback atual | "natural" no antes × depois do piloto | Mesmo aluno, mesma aula (V3) |

## 8. Riscos

| Risco | Cuidado |
|---|---|
| Pausa maior trazer de volta a imagem parada no corte | Teto de 0,25 s no respiro do plano que entra, coberto por teste com ffmpeg real |
| Mudança de padrão marcar vídeos prontos para refazer, pagando | Revisão do Fable em tudo que toca hash, chaves de clipe e "desatualizado"; a troca da estabilidade da voz saiu do lote por isso |
| Sorriso some de vez e o apresentador parece frio | O sorriso continua nas boas-vindas e no retorno positivo; o piloto (M11) confere |

## 9. Registro

```
Lote M1–M5b · Autor: Opus · Revisor: Fable (APROVA COM AJUSTES, 2026-12-09; 7 achados, ajustes aplicados:
  M4 e M6 retirados, corte do pedido de movimento corrigido com teste, versões de prompt atualizadas,
  importador registrado como M13)
Verificação: media 366 · course-schema 440 · ai 210 · web/server 182 testes; typecheck limpo
Aprovação do dono: pendente para commit / PR / deploy
```

```
Lote E3 · Autor: Opus · Revisor: Fable (APROVA COM AJUSTES, 2026-12-09; grave: remontagem aplicava edição pendente
  do autor como corte; corrigido com remountProblem no estúdio e no worker. Médio: disjuntor ignora remontagem;
  corrida na criação vai para "de fora"; contagem igual ao enfileiramento. Folga de vagas e renovação: E3b)
Verificação: media 366 · web 646 · worker 168 testes; typecheck limpo; tela não vista no navegador
Aprovação do dono: pendente para PR / main / deploy
```

```
Lote E4 · Autor: Opus · Revisor: não exigido (tela do estúdio; não toca custo, hash nem mídia; a troca de gesto
  usa a mesma gravação de edição manual, que marca o vídeo desatualizado)
Verificação: course-schema 446 · ai 210 · web 648 testes; typecheck limpo; tela não vista no navegador
Aprovação do dono: pendente para PR / main / deploy
```

```
Lote M7 · Autor: Opus · Revisor: Fable (APROVA COM AJUSTES, 2026-12-10; grave: nota medida pelo rascunho, não pelo
  vídeo; corrigido com as tomadas do job. Médio: dedupe só com achado que fala de sorriso; 'explaining' sem teto e
  um achado por cena; ação grátis em vez de redirigir. Pendente: validador da diretora em M9)
Verificação: ai 218 · worker 172 · web 648 testes; typecheck limpo
Aprovação do dono: pendente para PR / main / deploy
```

```
Lote M9 · Autor: Opus · Revisor: não exigido (pós-processamento da proposta da diretora; não toca custo, hash,
  "desatualizado" nem o prompt; o gesto padrão sugerido não mudou, então avaliações e avisos existentes seguem iguais)
Verificação: course-schema 446 · ai 221 · web 649 · worker 172 testes; typecheck limpo
Aprovação do dono: pendente para PR / main / deploy
```
