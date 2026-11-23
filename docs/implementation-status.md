# Estado da implementação

Atualizado em 2026-11-22 (captura de apresentador real, mapa mental e joinha nos vídeos; o restante do cabeçalho é de 2026-10-23) · incremento 1 (fluxo vertical) + assistente de montagem, agente de construção e vídeo por cena. Legenda: **Pronto** = implementado e testado; **Parcial** = funciona com limitações descritas; **Simulado** = existe só como fake explicitamente identificado; **Futuro** = apenas contrato/planejado.

## Incremento 1 — fluxo vertical

| # | Item | Estado | Evidência / limitação |
|---|---|---|---|
| 1 | Projeto executável, migrations e seed idempotente | Pronto | `pnpm db:migrate`, `pnpm db:seed` (rodado 2× sem duplicar); `packages/db/migrations/0000_initial.sql` |
| 2 | Autenticação e separação equipe/aluno | Pronto | Better Auth (sessão em banco), papéis por `workspace_memberships`; `requireStaff/requireEditor/requireAdmin/requireOwnEnrollment`; e2e `aluno não acessa o estúdio` |
| 3 | Curso, módulo e aula persistidos com rascunho editável | Pronto | `course_drafts` (JSONB + `revision`), `draft_revisions`; concorrência otimista testada (`saveDraft` CONFLICT) |
| 4 | Editor de blocos e mapa React Flow sincronizados | Pronto | Mesmo objeto `lesson.graph`; mapa altera só `layout.positions`; conexão por handle de opção cria/replace aresta com `optionId`; e2e `studio.spec.ts` |
| 5 | Validação estrutural e publicação de snapshot imutável | Pronto | `compileCourse` (12 testes), `publishCourse` bloqueia com `PUBLISH_BLOCKED` + issues; `course_versions` |
| 6 | Matrícula por administrador e player real | Pronto | `enrollStudent` fixa a versão; página de matrículas; `LessonPlayer` compartilhado entre LMS e prévia; e2e desktop + mobile |
| 7 | Escolhas → consequências diferentes → reencontro | Pronto | Curso seed; testes do motor e de integração verificam `cons_aceita`/`cons_negocia` → `conteudo_negociar` |
| 8 | Reflexão livre e avaliação determinística | Pronto | `reflection` (registra, não avalia; min/max), `assessment` (single/multiple, `all_correct`/`min_correct`, `maxAttempts`) |
| 9 | Retomada e proteção contra eventos duplicados | Pronto | `startOrResumeAttempt`; `learner_events (attempt_id,event_id)` único → replay; `FOR UPDATE` + `expectedRevision` → 409 (teste com `Promise.allSettled` de duas "abas") |
| 10 | Relatório básico por matrícula | Pronto | `getEnrollmentReport`: progresso, caminho, respostas, resultado por objetivo (demonstrado/tentado/não demonstrado/não alcançado) |

## Motor e contrato

| Item | Estado | Notas |
|---|---|---|
| Blocos `scenario, content, choice, consequence, reflection, assessment, end` | Pronto | executor + renderer registrados |
| Blocos `dialogue, task, evidence, resource_simulation, ai_feedback` | Futuro | contratos Zod existem; compilador bloqueia publicação; editor não oferece |
| DSL de condições/efeitos | Pronto | tipada, validada, sem eval; `answered`/`passed` para ramificar por resposta |
| Ciclos | Parcial | ciclos irrestritos bloqueados; repetição só via `maxAttempts` da avaliação |
| Progresso por requisitos alcançáveis | Pronto | ramos exclusivos não inflam o denominador (teste) |
| Migração de `schemaVersion` | Pronto (infra) | `migrateCourseDocument` com cadeia vazia (só v1) |
| Migração de matrículas para nova versão | Futuro | alunos permanecem na versão fixada |
| Mídia em blocos (`media` ref) | Pronto | upload com detecção por assinatura, entrega com Range, `generatedFrom` + `stale` |

## Estúdio (apps/web)

| Item | Estado | Notas |
|---|---|---|
| Biblioteca com status, autor, versão, pendências, duplicação | Pronto | duplicação via `POST /api/courses/[id]/duplicate` (botão na UI: ver status do editor) |
| Briefing estruturado, objetivos, árvore de módulos/aulas | Pronto | `/estudio/cursos/[id]` (Visão geral), reordenação por botões, pendências ao vivo com `compileCourse` |
| Editor de blocos + mapa React Flow | Pronto | formulários por tipo, construtor de condições (subconjunto da DSL), variáveis, validação ao vivo e sob demanda |
| Autosave com revisão, conflito, desfazer, restaurar revisões | Pronto | debounce 1,2 s, `expectedRevision`, 409 mantém alterações locais, undo (50), drawer de revisões com restauração |
| Prévia com o mesmo player do LMS | Pronto | `LessonPlayer` + `createPreviewDriver` sobre `POST /api/preview/step` (sem persistência); e2e |
| Mídia da cena: upload, biblioteca, geração por avatar, status do job, marcação de desatualizada | Pronto (modo simulado verificado) | painel no formulário do bloco; confirmação explícita de ação paga; polling do job; rebase automático quando a única diferença no servidor é a mídia anexada pelo worker |
| Revisão com erros/avisos e publicação explícita | Pronto | `/estudio/cursos/[id]/revisao` |
| Matrícula por administrador e relatório | Pronto | `/estudio/cursos/[id]/matriculas`, `/matriculas/[enrollmentId]` |
| Assistente de montagem (wizard em 6 passos) | Pronto | e2e `wizard.spec.ts` de ponta a ponta em modo demo (tema → fontes → estrutura por IA → apresentação → aulas por IA → publicar → painel → storyboard); verificado também no navegador | `/estudio/novo` → `/estudio/cursos/[id]/montar`; estado em `document.wizard` |
| Agente de construção: propor estrutura, gerar aulas, propostas com baseRevision, aprovação em lote, conflito | Pronto | OpenAI **testado contra a API real** (`gpt-5.5`, proposta de estrutura em 38 s com fontes); Anthropic implementado (`claude-opus-5-5`, `messages.parse`) mas sem chave para teste; modo demo `AI_PROVIDER=fake` — 8 testes unit + 3 integração |
| Fontes: texto colado, PDF/TXT/MD, OCR sinalizado, trechos por página | Pronto | worker extrai com `pdf-parse`; URL/DOCX/transcrição: futuro |
| Storyboard de aula (cenas, edição inline, inserir/excluir com religação, avisos em linguagem humana, mídia por cena) | Pronto | `?modo=avancado` mantém o editor técnico |
| Galeria de apresentadores, vozes e ambientes | Pronto | `document.presentation`; fundo por cor ou imagem (enviada ao HeyGen como asset) |
| Comandos finos do agente (Variar experiência, Expandir consequência, Revisar dificuldade, Verificar fontes) | Futuro | o orquestrador aceita `instruction` livre por execução |
| Acompanhamento de produção (tarefas, falhas, custos) | Futuro | fase C |

## LMS

| Item | Estado | Notas |
|---|---|---|
| Login, cursos matriculados, retomada | Pronto | `/aprender`, `/aprender/[matrícula]` com "Retomar de onde parou" e status por aula |
| Player em cartões, seleção e texto, consequência, orientação | Pronto | `LessonPlayer`: progresso real, feedback da escolha, retry de avaliação, conclusão ≠ domínio, 409 → ressincroniza, reenvio com o mesmo `eventId` |
| Progresso por atividades e competências | Pronto (backend) | `computeProgress`, `summarizeObjectives` |
| Certificado/declaração simples com regras explícitas | Parcial | texto de declaração na página do curso; sem PDF |
| Acessibilidade (teclado, foco, contraste, rótulos, reduced motion) | Parcial | CSS global + componentes; auditoria formal pendente |
| IA durante a aprendizagem | Futuro | fase D |

## Infra e operação

| Item | Estado | Notas |
|---|---|---|
| Worker (outbox por polling) | Pronto | processa `course.published`, `enrollment.created`, `lesson.completed`, `course.completed` (apenas log) |
| BullMQ/Redis | Futuro | entra com jobs de ingestão/mídia; Redis instalado localmente mas não usado |
| Adapter LLM | Simulado | `FakeLlmAdapter` explicitamente identificado; `AI_PROVIDER` ≠ `fake` lança erro "não implementado" |
| HeyGen v3 (vídeo com avatar) | Parcial | avatares/vozes reais listados; **upload de asset corrigido para multipart e verificado contra a API real**; geração de vídeo ainda não concluída (fila pausada aguardando o autor). Disjuntor pausa a fila do curso após 3 falhas iguais em 10 min |
| ElevenLabs TTS | Pronto | síntese real executada (83 narrações, ~26 mil caracteres, incidente de 2026-10-23); narração é gravada antes do upload e reaproveitada por hash de cena em qualquer retry |
| Jobs de mídia (worker) | Pronto | estados, tentativas limitadas, backoff, reconciliação por webhook e polling, download para storage próprio, anexo ao nó; verificado em modo simulado |
| Storage | Pronto (S3 não testado contra bucket real) | adapter local e S3-compatível (`@aws-sdk/client-s3`, multipart via lib-storage, Range), 15 testes sem rede; guia de deploy com política IAM mínima |
| Docker (web/worker), Compose, EasyPanel, health check, backup | Pronto (não testado em build) | `Dockerfile.web`, `Dockerfile.worker`, `docker-compose.yml`, `deploy/easypanel.md`; build de imagem não executado neste ambiente (sem Docker) |
| Webhooks CRM/n8n | Futuro | formato versionado do outbox já existe |

## Testes executados

- `packages/course-schema`: 12 testes (compilador, schema, curso seed) — **passaram**.
- `packages/course-engine`: 9 testes (transições, retries, condições, progresso, objetivos) — **passaram**.
- `packages/db`: 10 testes de integração com PostgreSQL real (idempotência, concorrência, versão fixada, publicação bloqueada, conclusão de curso) — **passaram**.
- `packages/ai`: 8 testes (roteiro→grafo, reparo, fallback, config, modo demo) — **passaram**.
- `apps/worker`: 3 testes de integração (fontes PDF/OCR, fluxo completo de propostas, conflito) — **passaram**.
- `packages/media`: 10 testes (HeyGen v3, ElevenLabs, assinatura de webhook, hash de cena, sniff) — **passaram**.
- Playwright (`apps/web/e2e`): `learner.spec.ts` 3/3 (desktop e mobile), `studio.spec.ts` 4/4 (storyboard, publicação, prévia, mídia), `wizard.spec.ts` 1/1 — **passaram** contra o dev server com seed e worker em modo demo.

## Revisão de código (2026-10-23)

Auditoria independente (somente leitura) com 20 achados; corrigidos nesta rodada, com testes de regressão:
- Compilador: opção com única saída condicional sem fallback agora bloqueia (aluno ficaria preso); fallback com condição é erro; ciclo não gera "beco sem saída" espúrio.
- Autenticação: cadastro público desligado (`disableSignUp`); contas só por administrador/seed.
- Worker: varredura de execuções do agente presas em `running` (worker caiu) e fontes em `processing`; rota `POST /api/agent-runs/[id]/cancel`; eventos lentos com concorrência limitada.
- Mídia: retry nunca sintetiza/reenvia o áudio de novo (sem recobrança); vídeo é anexado antes de marcar sucesso e o sucesso não sobrescreve cancelamento; dedupe de jobs por cena com índice único parcial no banco; limite e timeout no download; fundo de imagem validado no workspace; documentos (PDF de fonte) só para a equipe.
- Propostas: conflito também para estrutura (objetivos/esqueleto editados após a proposta); aplicação e lote em transação única; ids inválidos do LLM entram no ciclo de reparo.
- Progresso: o primeiro salto respeita as condições do estado atual (ramos impossíveis não inflam o denominador).
- Matrícula idempotente sob concorrência; health check sem detalhes do banco; assinatura de webhook validada como hex.

Pendentes (baixa severidade, registrados): retenção configurável de respostas livres/logs; custo real do ElevenLabs em USD (só caracteres); uploads ainda são lidos em memória (limite por `content-length`).

## Direção cinematográfica (2026-10-23)

Ver [direcao-cinematografica.md](direcao-cinematografica.md). Entregue e testado em simulação: contrato de direção, kit de câmeras (inclui gerar ângulo com IA, pago com confirmação), IA diretora com validação e reparo, painel "Direção" com editor de planos e animatic, pipeline por planos no worker (narração única com timestamps, clipes por plano, slides, letreiros, PiP, transições, reaproveitamento por plano) e simulação com apresentador substituto. Em andamento: "cena em movimento" (apresentador caminhando com narração por cima). Nenhuma cena dirigida real foi gerada ainda (aguarda aprovação de custo).

## QA completo (2026-10-24)

Quatro frentes (código, prompts, estúdio, aluno) em simulação; relatório em
[qa/qa-completo-2026-10-24.md](qa/qa-completo-2026-10-24.md). Corrigidos os
achados altos e médios: segurança de cobrança (chave de repetição, resgate de
clipes pagos, cancelamento, isolamento por workspace, parse da ElevenLabs),
pedido de caminhada coerente e sem a pessoa no fundo, gênero configurável,
assistente com escopo e trava de pagamento corretos, legendas WebVTT em todo
vídeo, player no celular e acessibilidade. Teste real anterior: 2 vídeos
dirigidos gerados (abertura com caminhada + cena com slide); a regeneração com
as melhorias aguarda aprovação de custo.

## Curso curto, voz de ensino e Avaliador (2026-10-24/25)

- **Motor recalibrado**: meta padrão 15 min (10/15/20/30/45); aula = situação →
  decisão (3 opções) → consequências → Dica → fecho; tetos verificados com reparo
  (≤ 7 cenas, ≤ 45 palavras na tela, ≤ 60 faladas, opções ≤ 12 palavras);
  `courseLengthReport` gera avisos `LESSON_TOO_LONG`/`COURSE_TOO_LONG`.
- **Voz de ensino**: regras de mentor falando com "você" em todas as cenas,
  consequência como feedback direto; validador `THIRD_PERSON_NARRATION` /
  `NOT_TEACHING` (reparável); foco de revisão `teaching`.
- **Avaliador** (`evaluate_lesson`): nota 1–5 por dimensão (conteúdo, voz
  narrativa, perguntas, decisões, realismo, fala, postura, aparência, fundo, voz,
  realismo visual) com evidência, problema, correção e ação; texto via LLM +
  validadores; vídeo via quadros (ffmpeg) + visão (OpenAI/Anthropic) + métricas
  de ritmo das legendas; tabela `lesson_quality`; painel "Avaliação" por aula,
  cartão "Qualidade do curso" e aviso na revisão.
- **Player**: decisão sobre o vídeo em colunas quando as opções são curtas e o
  quadro comporta; abaixo do vídeo (com confirmar fixo) quando longas, quadro
  baixo ou celular.
- **Curso "Primeira entrevista de emprego"**: 77 → 35 cenas, ~45 → ~15 min, voz
  de ensino aplicada (rev. 106); avaliação do texto: 5/4/4/5/5. Os 59 vídeos
  antigos ficaram desatualizados (regeração aguarda aprovação de custo).
- Infra: worker recusa tarefas desconhecidas (evita gerar aula por engano com
  código antigo); modo real do worker em `tsx watch`.

## Plano: motor autônomo (sem sessões nem scripts)

Origem: lote de 12 cursos (2026-10-30). Análise em `docs/aderencia-motor-lote.md`.
Meta: uma pessoa monta um curso inteiro pelo estúdio, e pilota 12 de uma vez, sem
o Claude e sem o Terminal. Ordem de entrega:

| # | Item | Estado | Pronto quando |
|---|---|---|---|
| A1 | **Novo instrutor** em `/estudio/modelos/instrutores/novo` (até 22/11 ficava dentro de `/estudio/modelos`): descrição → personagem → 3 câmeras no estúdio 6/7/8 → voz da biblioteca → grava presenter + kit | Feito (31/10) | Botão "Novo instrutor": orçamento (4 visuais HeyGen) → "Aprovar e gerar" → progresso por câmera; estado gravado no próprio instrutor (`data.creation`), retomar não paga de novo. API `POST /api/library/instructors` (+ `/:key` para cada passo). Mesma máquina de estados do script (`advanceInstructor`, `@lms/media`). Kit novo copia marca/direção/regras/alunos do kit mais recente do estúdio. Testado só em simulação |
| A2 | **Importar roteiro GPT** em `/estudio/novo`: `.md` → rascunho cena por cena, com kit e paleta escolhidos | Futuro | Mesmo resultado do `import-markdown-course.ts --kit`; mostra os avisos do formato |
| A3 | **Paleta do vídeo** (`branding.videoPalette`) nos detalhes do curso, com prévia do véu | Futuro | Clássica/invertida/personalizada; contraste conferido (hoje: script) |
| A4 | **Teto de gasto** na tela do workspace (`spend_limits.mediaDailyUsd`/`aiDailyUsd`) | Futuro | Só admin; mostra o gasto das últimas 24 h (hoje: SQL) |
| A5 | **Saldo do HeyGen** antes de disparar (créditos de API) e erro claro de "sem crédito" | Futuro | Orçamento avisa antes de gerar quando o saldo não cobre (hoje: falha no meio) |
| A6 | **Republicar movendo matrículas** pela tela, quando aulas e cenas são as mesmas | Futuro | Hoje: `publicar-e-matricular.ts` |
| A7 | **Painel de lote**: cursos com etapa atual (rosto → kit → orçamento → gravação → QA → publicado), custo, "aprovar tudo até US$ X" | Futuro | Substitui `lote-rostos.sh`, `aplicar-kit.ts`, `lote-videos.sh` e as 12 sessões |
| A8 | **QA automático ao fim da gravação**: quadro de cada cena (rosto, pílulas, letreiro, marca d'água, cores) + checagem de texto (nomes, CIEE/IEL, slogan) | Futuro | Relatório por curso no painel; bloqueia publicar se falhar |
| A9 | Correção do letreiro/título em minúscula com ponto ("acabou minha tarefa. e agora?.") | Futuro | Achado do curso 10 |
| A10 | Vídeo que falha sem ser cobrado (ex.: "Insufficient credits") não conta no teto de 24 h | Futuro | Hoje soma a estimativa; o piloto do lote zera à mão |
| A11 | Pílulas a partir do "Texto na tela" quando o roteiro não tem `Cartão:` | Futuro | Achado do curso 02 |
| A12 | Cartão "Pergunta a seguir" com fato + pergunta inteira (até 22 palavras; letra menor nos longos) | Feito (31/10) | `teaserQuestion` em `zones.ts`; cartões dos 14 cursos reescritos sem regravar (`ajuste-fino.ts --teaser`) |
| A13 | Fila com retomada automática: regravar o que falhou por crédito quando houver saldo | Futuro | Hoje: `lote-piloto.sh` |
| A15 | **Volume normalizado** na composição (loudnorm 2 passadas, ganho linear, −16 LUFS / pico −1,5 dBTP) em toda saída: cena montada, plano único e apresentador posicionado; `metadata.loudness` no asset e aviso "voz baixa" abaixo de −19 LUFS | Feito (31/10) | `packages/media/src/compose/loudness.ts`. Cursos já publicados nivelados com `apps/worker/src/scripts/normalizar-volume.ts` (grátis, refaz do original as cópias −20 do curso 12) |
| A14 | **Reação da instrutora a cada resposta** (padrão): vídeo curto por opção, tocado logo depois da escolha, antes de "Sua escolha" / ▶ Assistir. Roteiro GPT com `Reação:` por opção; importador, orçamento, gravação e player | Em andamento (sessão da ponte) | Pedido do usuário em 30/10: "quero tudo, no motor e nos cursos; a criação dos novos já deveria ter isso padrão". Aplicar também nos 14 cursos existentes. Gravação aprovada pelo usuário: "Eu aprovo se ficar nessa faixa até usd 10" (teto de US$ 10 por curso) |
| A16 | **Pré-carga no player**: enquanto um vídeo toca, o navegador já baixa a cena seguinte e as reações da próxima pergunta (sem espera na troca vídeo → pergunta → reação → vídeo) | Feito (31/10) | `video-prefetch.tsx` (até 5 vídeos) |
| A17 | **Ajuste fino sem regravar** no estúdio: na cena com vídeo dirigido, "Ajuste fino (sem regravar, grátis)" — tirar trecho, tirar a primeira/última frase (corte por palavra, boca sincronizada), trocar o cartão "Pergunta a seguir"; na decisão, "Começar direto no conteúdo" tira a interjeição repetida da reação | Feito (31/10) | Job de mídia `input.kind = 'adjust'` (custo 0, só ffmpeg; roda em modo demo) via `POST /api/courses/:id/media-jobs/adjust`; estado acumulado em `media.adjust`; lógica em `apps/worker/src/adjust.ts` (scripts `ajuste-fino.ts`/`aparar-reacoes.ts` usam o mesmo módulo). Só no modo avançado do editor; falta no storyboard |
| A18 | **Roteiro sem molde**: abertura do jeito de cada instrutor, sem explicar a plataforma; chamada = fato da situação + a mesma pergunta do bloco (`callFromSituation` quando o roteiro não traz); reações sem interjeição repetida | Feito (31/10) | Prompt do GPT e importador. Falta: QA acusar abertura repetida entre cursos e fato só no texto |

## Apresentador real: captura e geração (2026-11-22)

Para o podcast em vídeo dos cursos (`podcast-cursos/`): guardar fotos e voz de uma pessoa real que autorizou e, com orçamento e aprovação, gerar o avatar e a voz clonada. O que falta e as dúvidas estão em [apresentador-real-proximo-passo.md](apresentador-real-proximo-passo.md).

| Item | Estado | Notas |
|---|---|---|
| Página "Novo apresentador real" (`/estudio/modelos/apresentadores/novo`) | Pronto | Nome, 3 a 6 fotos (arquivo ou câmera, com as 5 poses + 1 extra), voz (microfone ou arquivo), termo e salvar no mesmo painel. Verificada no navegador em simulação (`web-seguro`); câmera e microfone exercitados com dispositivos simulados, porque o painel de teste bloqueia os reais |
| Validações de servidor | Pronto | Aceite antes de tudo e versão do termo; tipo pelos bytes; foto até 5 MB e lado menor ≥ 480 px; voz até 10 MB, só áudio, 10 s a 2 min com duração medida por ffmpeg. 21 testes (`apps/web/src/server/presenter-capture.test.ts`) + 4 do medidor (`media-probe.test.ts`) |
| Banco | Pronto | `presenter_captures` (migration `0026_apresentador_real`, aditiva); estado `awaiting_generation`; 9 testes com Postgres (`packages/db/test/presenter-captures.test.ts`) |
| Acesso aos arquivos | Pronto | Só `admin` e `author`; fora da biblioteca de mídia e do reaproveitamento por sha256; sem cache. 3 testes na rota de assets |
| Página "Apresentadores reais" (`/estudio/modelos/apresentadores`): lista com "aguardando geração" e exclusão | Pronto | Apaga arquivos, captura, autorização e assets; auditoria sem nome |
| Modelos em páginas separadas | Pronto | `/estudio/modelos` virou índice (atalhos de criar + uma entrada por tipo, com quantidade); cada tipo tem a sua página (`/estudio/modelos/kits`, `instrutores`, `estudios`, `vozes`, `marca`, `direcao`, `alunos-de-teste`, `regras`); "Novo instrutor" saiu de dentro da lista para `/estudio/modelos/instrutores/novo`. Verificado no navegador em simulação |
| Gerar avatar (HeyGen) e clonar voz (ElevenLabs) | Pronto (uma execução real) | Rodou de verdade uma vez, em 22/11/2026, com aprovação do usuário: avatar pela foto, três câmeras no Estúdio 7 e voz clonada de três gravações, sem falha em nenhum passo; retratos guardados na plataforma; kit `estudio7-real-tatyanne-40ft` na biblioteca. Ainda não houve vídeo produzido com esse avatar, nem exclusão real no fornecedor. Página `/estudio/modelos/apresentadores/<id>`: orçamento (o que sai da plataforma, custo estimado, teto de 24 h, autorização) → "Aprovar e gerar" → avatar pela foto (`POST /v3/avatars type=photo`) → 3 câmeras no estúdio → voz clonada (`POST /v1/voices/add`) → instrutor (marcado `realPerson`) + kit na biblioteca. Estado gravado na captura a cada passo; retomar não paga de novo. Testes: máquina de passos e adaptadores (`packages/media/test/real-presenter.test.ts`), servidor (`apps/web/src/server/presenter-generation.test.ts`) e repositório com Postgres (`packages/db/test/presenter-captures.test.ts`). Verificado no navegador em simulação |
| Produção do visual ("modo vaidade") | Pronto (só em simulação) | Opcional, pedida na aprovação: a geração para depois do avatar pela foto; o autor escolhe roupa (peça e cor), cabelo, barba, maquiagem, luz e retoque em listas fechadas (observação curta saneada), orça (≈ 1 crédito por opção), aprova de 1 a 2 opções, vê antes e depois e usa uma marcando que a pessoa viu e aprovou (gravado no estado e na auditoria, sem nome); as câmeras saem do visual escolhido. Num apresentador pronto, "Mudar o visual" gera as 3 câmeras de novo à parte e só então atualiza o instrutor e o kit (mesmas chaves); a voz não muda. Retratos das opções na pasta da captura; as opções ficam no personagem do HeyGen e saem com ele. Termo `2026-11-22-rascunho-2`. Testes: `packages/media/test/presenter-styling.test.ts`, `apps/web/src/server/presenter-generation.test.ts`, `apps/web/src/lib/legal/presenter-consent.test.ts`. Não rodou nos fornecedores pela tela (só o teste manual do script); tela não verificada no navegador. Ver [apresentador-real-proximo-passo.md](apresentador-real-proximo-passo.md#produção-do-visual-implementada-em-22112026) |
| Exclusão no fornecedor | Parcial | Excluir o apresentador apaga antes o personagem no HeyGen (`DELETE /v3/avatars/{grupo}`) e a voz no ElevenLabs (`DELETE /v1/voices/{id}`), depois o instrutor e o kit da biblioteca, os arquivos e os registros. "Apagar avatar e voz" faz só a primeira parte. Servidor em simulação recusa apagar geração real. Não testado contra os fornecedores |
| Câmera guiada | Pronto | A tela mostra a pose de cada foto (nome, instrução, desenho e oval de enquadramento), com contagem de 3 s e "pular". Exercitada com câmera simulada; a câmera real só fora do painel de teste, que a bloqueia |
| Voz em até três gravações guiadas | Pronto | Abertura, explicação, perguntas e fecho: cada uma com o texto e como falar, medidor de volume ao vivo, soma do tempo com a faixa ideal de 1 a 2 min (recomendação do ElevenLabs: mesmo tom em todas). Banco: coluna `voice_takes` (migration `0027_voz_em_gravacoes`, aditiva). Servidor: 10 s a 2 min cada, 3 min somadas, áudio quase mudo recusado. Exercitada com microfone simulado |
| Aviso "apresentadores gerados por IA" no vídeo | Futuro | Não existe ainda no pipeline nem no player. **Bloqueia publicar vídeo com apresentador real** |
| Termo de autorização | Parcial | Texto em rascunho, sem revisão jurídica |

## Mapa mental (2026-11-22)

Todo curso tem um mapa mental que o aluno vê e baixa. Plano em [planos/mapa-mental-e-podcast.md](planos/mapa-mental-e-podcast.md), seção 2. Não verificado no navegador.

| Item | Estado | Notas |
|---|---|---|
| Esquema e lógica pura | Pronto | `packages/course-schema/src/mind-map.ts`: nó (`id`, `label`, `lessonId?`, `children`), até 4 níveis e 2.000 nós; `buildMindMapSkeleton` (curso, módulos, aulas), `mergeMindMapIdeas`, `mindMapOf` (ideias guardadas ou só o esqueleto), `mindMapOutline`. Campo novo `extras.mindMap` no documento, opcional e sem padrão (documento antigo fica idêntico). Guarda as ideias por aula, não a árvore: renomear ou mover aulas não deixa o mapa velho. 10 testes |
| Tarefa de IA `mind_map` | Pronto | `packages/ai/src/mind-map.ts`: entrada = texto corrido de cada aula com cenas (`lessonPlainText`, que reaproveita `spokenTextOfNode`, agora em `@lms/course-schema`); saída `{ lessons: [{ lessonId, ideas }] }`; validação (aula existe, 2 a 5 ideias, sem repetir, até 60 caracteres, palavras tiradas do texto da aula) com até 2 reparos e descarte do que sobrar. Modelo de demonstração: primeiras frases curtas de cada aula. Migration `0028_mapa_mental` (aditiva, enum `agent_task`). Trava de gasto e teto de IA: os mesmos de `enqueueRun`. 8 testes + 3 com Postgres + 2 no worker |
| Estúdio | Pronto | Passo "Publicar" (`step-revisao.tsx`), bloco "Mapa mental do curso": gerar ideias-chave, prévia em árvore, aplicar, pedir outras ou descartar; conflito quando o texto de uma aula mudou depois do pedido (aplicar mesmo assim). Rota `POST /api/courses/[id]/agent/mind-map` |
| Página do curso (aluno) | Pronto | Bloco "Mapa mental do curso" depois dos materiais: árvore que abre e fecha (HTML, sem `@xyflow/react`), cada aula com link para a aula, botões com nome acessível, e a mesma informação como lista de tópicos. Cursos já publicados mostram o esqueleto sem republicar |
| Baixar | Pronto | PNG: `GET /api/enrollments/[id]/mapa-mental` (aluno da matrícula não cancelada e equipe do workspace; nome `mapa-mental-<curso>.png`). Árvore e fontes de `@lms/media/mind-map-image`; a web rasteriza com o `ImageResponse` do Next (satori + resvg em WebAssembly), o worker com `renderMindMapPng` (satori + `@resvg/resvg-js`). Impressão: `/mapa-mental/[id]/imprimir` (A4 em pé, "Salvar como PDF"). 5 testes da rota + 4 do desenho |
| Gerar automaticamente ao publicar | Futuro | Hoje só pelo botão no passo Publicar |

## Joinha nos vídeos (2026-11-22)

O aluno marca "Gostei" ou "Não gostei" em cada cena com vídeo; a equipe vê só números agrupados no painel do curso. Não verificado no navegador.

| Item | Estado | Notas |
|---|---|---|
| Banco | Pronto | Tabela `video_reactions` (migração aditiva `0029_joinha_nos_videos`, ainda não aplicada no banco de desenvolvimento): workspace, usuário, curso, matrícula, aula, cena, versão publicada e hash da gravação vistos, `up`/`down`, datas. Única por usuário + curso + aula + cena (a opinião sobrevive à republicação). Cascata com workspace, usuário, curso e matrícula. Repositório `videoReactions` (`setReaction`, `listOwnReactions`, `courseReactionSummary`); entra na exportação de dados do titular (`opinioesSobreVideos`). 5 testes com Postgres |
| Rotas do aluno | Pronto | `GET` e `PUT /api/enrollments/[id]/video-reactions` (`value: null` desmarca). Só o dono da matrícula (`requireOwnEnrollment`, estranho recebe 404); matrícula cancelada 403; aula e cena precisam existir na versão da matrícula e a cena precisa ter vídeo. Limite em memória: 60 marcações por minuto por pessoa (429). 8 testes |
| Player | Pronto | `VideoReactionsProvider` + `VideoReactionButtons` (`components/player/video-reactions.tsx`): clássico logo abaixo do vídeo (`video-scene.tsx`); palco na barra de controles (desktop) e numa linha abaixo dela (celular). Resposta otimista, volta atrás com aviso discreto se o servidor recusar; `aria-pressed`, alvo de 44 px, ícone preenchido quando marcado. Sem matrícula (prévia e modo de teste do estúdio) os botões não aparecem. Regras puras em `video-reactions-state.ts` (4 testes) |
| Estúdio | Pronto | Painel do curso (`course-panel.tsx`, depois de "Qualidade do curso", só com curso publicado): "Opinião dos alunos sobre os vídeos", totais e tabela por aula e cena ordenável (padrão: mais "não gostei" primeiro), linha "Cenas que não estão mais no curso" e selo quando há opiniões de uma gravação anterior. Os números aparecem a partir da primeira opinião, por decisão do dono do produto (a primeira versão exigia 10 pessoas por número; a lógica continua em `opinions-model.ts`, com `OPINION_MIN_GROUP = 1`) |
| Limitações | Parcial | No palco, a barra some quando a pergunta abre no centro (decisão com vídeo próprio): ali o joinha só aparece enquanto o vídeo está na barra. Reações em vídeo da instrutora a uma opção (`reaction`) não têm joinha. Painel separa gravações só como aviso (soma tudo) |

## Podcast do curso (2026-11-22)

Um episódio de duas vozes em torno de UMA pergunta do público, respondida com o que o curso ensina, opcional por curso (desligado por padrão), com roteiro conferido, revisão humana obrigatória, orçamento e gravação no ElevenLabs (Text to Dialogue). Receita do [piloto de escuta](planos/piloto-de-escuta-podcast.md); plano em [planos/mapa-mental-e-podcast.md](planos/mapa-mental-e-podcast.md), seção 3. Não verificado no navegador; nenhum teste chama fornecedor.

**Formato (22/11/2026, instruções `podcast_script@2026-11-22.2`).** Um episódio por curso, em torno de uma pergunta do público: o primeiro roteiro no formato de resumo (13 aulas em ordem, um ensinamento por aula, recapitulação) saiu com cara de aula repartida em falas. No máximo quatro aulas, em qualquer ordem; quatro momentos (a dúvida, a virada, o caso, e amanhã); a segunda voz opina e discorda, não é aluno; sem recapitulação. Roteiros antigos continuam válidos, aprovados e com o áudio atual: a pergunta não entra na impressão.

| Item | Estado | Notas |
|---|---|---|
| Esquema e regras | Pronto | `packages/course-schema/src/podcast.ts`: `extras.podcast` (aditivo e opcional) com `options` (ligado, duração `curto`/`completo`, segunda voz, pergunta do autor `question` com até 140 caracteres, contextos dos exemplos, o que evitar), `script` (pergunta do episódio `pergunta`, opcional; falas `{ id, quem, tipo, aulaId, texto }`, blocos, avisos, aprovação) e `audio` (asset, impressão do roteiro, duração, simulado, vozes, modelo e as falas de cada parte). `validatePodcastScript`: tamanho da duração (curto 1.500 a 1.900 caracteres; completo 4.200 a 4.900), fala acima de 230 ou vazia, `aulaId` inexistente, ensinamento sem aula, um exemplo novo por bloco (bloco = momento da conversa; sem blocos, nada é exigido por módulo), "podcast"/"episódio"/"ouvinte", e os avisos de forma `muitas_aulas` (mais de 5 aulas citadas), `pingue_pongue` (mais de 6 falas seguidas com menos de 80 caracteres alternando as vozes), `recapitulacao` (fala desse tipo) e `sem_pergunta`. Nenhuma regra exige todas as aulas nem a ordem do curso, e nenhuma bloqueia a aprovação. `publishedPodcastOf` decide o que o aluno recebe (com a pergunta, quando houver). 16 testes |
| Aprovação e áudio desatualizado | Pronto | A aprovação e o áudio guardam a impressão das falas (`podcastScriptHash`, quem fala e texto). Editar uma fala volta o roteiro para "a aprovar" e deixa o áudio "desatualizado", sem troca de estado explícita. **Regra escolhida (a mais simples e segura): áudio desatualizado nunca vai para o aluno**; para voltar, aprove e grave de novo (partes iguais às já gravadas não são pagas). Desfazer a edição até o texto aprovado reativa a aprovação e o áudio. Aprovação e áudio só são gravados pelo servidor: o autosave preserva os dois (`keepServerPodcastFields` no `PUT /draft`) e o rebase estreito do estúdio os trata como mídia |
| Tarefa de IA `podcast_script` | Pronto | `packages/ai/src/podcast-script.ts`: (a) gerar o episódio em torno da pergunta (a do autor entra como "PERGUNTA DO AUTOR"; a saída traz o campo `pergunta`); (b) conferir contra o texto das aulas (`podcast_script_check`); (c) reparar com os apontamentos e o tamanho (`podcast_script_repair`), até 2 reparos; o que sobra vira aviso ligado à fala. O reparo corta aulas em vez de comprimir e mantém a pergunta; a conferência aponta também história pessoal dos apresentadores, recapitulação e mais de dois nomes próprios. Público dos exemplos: alunos de teste da biblioteca (até 6), público e perfil do briefing e o resumo para o aluno; mais a pergunta e os dois campos do autor. Guarda-se a pergunta do autor, quando houver; senão a da IA. Modelo de demonstração determinístico no formato novo (uma pergunta, quatro blocos, até quatro aulas, três falas seguidas da mesma pessoa por bloco, sem recapitulação), dentro da faixa de tamanho e sem aviso das regras. Vira proposta; aplicar leva o roteiro para a revisão (sem aprovação). 19 testes + 2 no worker |
| Banco | Pronto | Migração aditiva **`0030_podcast_do_curso`** (ainda não aplicada no banco de desenvolvimento): valor `podcast_script` no enum `agent_task`, enum `podcast_job_status` e tabela `course_podcast_jobs` (estado, etapa, impressão do roteiro, entrada congelada, partes com chave e estado, caracteres totais e cobrados, custo e créditos estimados e reais, simulado, áudio final, erro, retomável, quem aprovou e quando). Uma gravação aberta por curso. Repositório `podcast`; `authoring.approvePodcastScript` e `setPodcastAudio`; o gasto do podcast entra em `mediaSpendSince` (teto de 24 h de mídia). Sem a migração, o worker avisa uma vez e o teto do vídeo segue funcionando. 8 testes com Postgres |
| Gravação (worker) | Pronto | `apps/worker/src/podcast.ts`: `POST /v1/text-to-dialogue?output_format=mp3_44100_128`, `eleven_v4`, `language_code: pt` (`ElevenLabsAdapter.textToDialogue`). Partes de até 2.000 caracteres divididas entre falas; falas seguidas da mesma voz viram uma entrada (`splitPodcastParts`). Cada parte tem chave (sha256 de textos, vozes, modelo e formato) e é guardada no storage e anotada ANTES da seguinte; parte já guardada neste ou em outro trabalho do workspace é reaproveitada. 429/5xx antes de cobrar voltam à fila (3 tentativas); erro depois de um 200 ou áudio pago sem guarda nunca é repetido nem retomável. Emenda e volume com ffmpeg (`joinPodcastAudio`: concat + loudnorm em 2 passadas, −16 LUFS / −1,5 dBTP / LRA 11, MP3 128 kbps mono). Custo real: soma do cabeçalho `character-cost` das partes pagas neste trabalho; dólar pela tabela sobre os caracteres pagos. Demonstração: MP3 de silêncio com a duração estimada, marcado como simulado, sem chamada. Gravação parada há 30 min vira falha retomável. 9 testes (cliente falso, ffmpeg real) + 8 em `@lms/media` |
| Orçamento | Pronto | Dólares por `elevenLabsUsdPer1kChars` sobre os caracteres cobrados e créditos estimados a 0,4 por caractere (medido no piloto); partes reaproveitadas custam zero; teto de 24 h conferido no orçamento e imposto ao aprovar (402). O roteiro do orçamento é conferido pela impressão ao aprovar (409 se mudou) |
| Estúdio | Pronto | Passo Publicar, seção "Extras do curso" (mapa mental + "Podcast do curso", `components/studio/wizard/podcast-block.tsx`): ligar, duração, voz que conduz (sempre a do curso; sem voz do ElevenLabs o bloco explica e não deixa gerar), segunda voz da biblioteca (sugerida: gênero diferente), "Pergunta do episódio (opcional)" (em branco, a IA escolhe), campos livres, gerar roteiro e levar a proposta para a revisão. Página `/estudio/cursos/[id]/podcast` (`podcast-review.tsx`): a pergunta do episódio no topo, editável (não desaprova o roteiro), falas editáveis (voz, tipo, aula, texto, subir, descer, inserir, remover), exemplos novos destacados com manter / trocar texto / remover, avisos ao lado da fala, contador de caracteres e duração estimada, "Aprovar roteiro", orçamento, "Aprovar e gravar", acompanhamento, cancelar, retomar e ouvir o áudio |
| Rotas | Pronto | `POST /api/courses/[id]/agent/podcast-script`; `GET /api/courses/[id]/podcast`; `POST /api/courses/[id]/podcast/approve`, `/quote`, `/record`; `POST /api/courses/[id]/podcast/jobs/[jobId]/cancel` e `/resume`; `GET /api/enrollments/[id]/podcast` (MP3 com Range; `?download=1`) |
| Página do curso (aluno) | Pronto | Bloco "Podcast do curso" depois do mapa mental (`course-podcast.tsx`), só quando a versão publicada tem podcast ligado, roteiro aprovado e áudio que bate com ele: a pergunta do episódio como subtítulo (quando existe), tocar/pausar, barra de tempo, velocidade 1×, 1,25× e 1,5×, transcrição que abre ("Voz 1" e "Voz 2", sem as marcas de reação) e "Baixar MP3". Mesma permissão do mapa mental e dos materiais: a matrícula não cancelada e a equipe do workspace; o arquivo do podcast pela rota de assets é só da equipe. 5 testes da rota + 2 do rebase |
| Podcast visual | Preparado | Por fala ficam guardados quem fala, texto, ordem (`script.lines`) e a parte de áudio a que pertence (`audio.parts[].falaIds`); o asset de cada parte fica no trabalho. A documentação do ElevenLabs lista `POST /v1/text-to-dialogue/with-timestamps` (áudio com alinhamento por caractere e segmentos por voz), pelo mesmo preço por caractere; **não conferido nesta sessão** (nenhuma chamada ao fornecedor). Para o vídeo, trocar a chamada por essa e guardar a resposta bruta antes de interpretar, como a narração faz |
| Limitações | Parcial | Áudio simulado (modo de demonstração) também aparece para o aluno se for publicado; não há aviso na confirmação de publicação. Não gera automaticamente ao publicar. Não há lote para vários cursos |

## Bloqueios externos

- Sem `HEYGEN_API_KEY`/`ELEVENLABS_API_KEY`: os adapters e o pipeline estão implementados e testados com `fetch` falso e em modo simulado; **o teste de ponta a ponta contra HeyGen/ElevenLabs permanece bloqueado** até as chaves existirem no `.env`. Agente de construção (Anthropic/OpenAI) e S3 seguem como futuro.
- Docker não está instalado nesta máquina: Dockerfiles e Compose foram escritos mas o build de imagem não foi executado.
