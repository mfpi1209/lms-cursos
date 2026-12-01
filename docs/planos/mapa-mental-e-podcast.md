# Plano: mapa mental e versão podcast em todos os cursos

Nota de 22/11/2026. Pedido: todo curso com um **mapa mental** que o aluno vê e baixa, e com uma **versão podcast em áudio** para ouvir quando quiser, no estilo do Audio Overview do NotebookLM. Nada disto foi implementado. Este plano se apoia em duas pesquisas feitas hoje: uma na web (NotebookLM e ElevenLabs) e uma no código.

## 1. O que o NotebookLM faz e o que copiamos

O que é oficial do Google (ajuda do produto, consultada em 22/11/2026):

- **Áudio:** quatro formatos. "Deep Dive" (dois anfitriões, o padrão), "Brief" (uma voz, menos de 2 min), "Critique" e "Debate". Três durações. Aceita um pedido livre de foco e de nível do ouvinte. Funciona em português do Brasil. O Google avisa que o áudio reflete as fontes e pode ter imprecisões.
- **Mapa mental:** diagrama em ramos que abrem e fecham; clicar num nó faz uma pergunta sobre aquele tópico; tem botão de baixar.

O que a equipe contou em entrevista (não é documentação): os dois anfitriões são personas com ângulos diferentes, que puxam um ao outro; o episódio tem um objetivo final e revelações graduais, com algum desacordo; eles não dizem o próprio nome; o texto marca pausas e reações, e o modelo de voz acrescenta entonação, respiração e riso. O Google **não publica** o roteiro nem o funcionamento interno.

O que os projetos abertos (NotebookLlama, Podcastfy, Open NotebookLM) têm em comum: um modelo de linguagem escreve o diálogo a partir das fontes, outro passo reescreve para soar falado, depois vem a voz por falante e a montagem. A naturalidade fica limitada pela voz, e os prompts pesam muito.

**O que vamos fazer igual:** roteiro em diálogo de duas personas, escrito a partir do conteúdo, com reescrita para fala; formato curto de uma voz como opção.

**O que vamos fazer melhor, porque temos o curso estruturado:**

- **Fidelidade conferida.** O NotebookLM parte de documentos soltos. Nós temos objetivos, módulos, aulas e cenas. Cada fala do roteiro aponta a aula de onde veio, e um segundo passo confere se há afirmação sem origem antes de gastar com voz.
- **Mapa que leva à aula.** Clicar num nó abre a aula correspondente, em vez de uma conversa.
- **As mesmas vozes do curso.** O anfitrião pode ser o instrutor do curso, inclusive um apresentador real com voz clonada (o termo de autorização já fala em "vídeos e podcasts educacionais").
- **Revisão humana e custo à vista.** Roteiro aprovado por uma pessoa, orçamento antes, teto de gasto, como já é com o vídeo.

## 2. Mapa mental

| Peça | Como |
| --- | --- |
| De onde sai | Do documento do curso (`CourseDocumentSchema`): título na raiz, módulos, aulas e, em cada aula, de 2 a 5 ideias-chave |
| Quem escreve as ideias-chave | Uma tarefa nova de IA (`mind_map`), com saída validada por esquema: árvore de até 4 níveis, rótulos curtos, cada folha ligada a uma aula. A estrutura (módulos e aulas) vem pronta do curso, sem IA |
| Onde fica guardado | No documento do curso (campo novo, aditivo), para ser congelado em cada versão publicada junto com o resto |
| Como o aluno vê | Bloco "Extras do curso" na página da matrícula, ao lado dos materiais (`CourseMaterials`): árvore que abre e fecha, com clique que leva à aula. A mesma árvore existe como lista de tópicos, para leitor de tela |
| Como o aluno baixa | PNG gerado no servidor (as bibliotecas `satori` e `@resvg/resvg-js` já estão no projeto) e uma página de impressão para salvar em PDF, como o certificado |
| Custo | Só a IA de texto: centavos de dólar por curso. Sem fornecedor de voz ou vídeo |

O estúdio já tem `@xyflow/react`, mas só no editor. Para o aluno, um desenho próprio em SVG é mais leve e mais fácil de tornar acessível.

## 3. Versão podcast

**Roteiro (o que decide a qualidade).** Tarefa nova de IA (`podcast_script`), em três passos: (1) esqueleto do episódio a partir dos objetivos e das aulas: gancho, de 3 a 5 blocos, recapitulação, convite a voltar ao curso; (2) diálogo entre duas personas, uma que conduz e uma que pergunta como o aluno perguntaria, com as marcas de fala (pausa, reação, retomada); (3) conferência: cada afirmação precisa de uma aula de origem, e o que não tiver volta marcado para a revisão. A pessoa revisa e aprova o roteiro no estúdio antes de qualquer áudio.

**Decisão de 22/11/2026: um episódio por curso, em torno de uma pergunta do público.** O formato de resumo acima foi trocado. O primeiro roteiro gerado de verdade (84 falas, curso "Minha primeira vaga") saiu com cara de aula repartida em falas: as 13 aulas em ordem, um ensinamento por aula, sempre pergunta, regra, exemplo e aprovação, e recapitulação no fim. Agora o episódio gira em torno de UMA pergunta do público (a do autor, se ele escrever; senão a IA escolhe), usa no máximo quatro aulas, em qualquer ordem, e tem quatro momentos: a dúvida, a virada, o caso, e amanhã. A segunda voz é outro adulto com opinião, não aluno nem entrevistador; não há recapitulação. Instruções `podcast_script@2026-11-22.2`.

**Voz.** Duas opções na ElevenLabs, as duas documentadas:

| Caminho | A favor | Contra |
| --- | --- | --- |
| **Text to Dialogue** (modelos v3 e v4): mandamos o nosso roteiro, cada fala com a sua voz | Controle do roteiro e da fidelidade; aceita voz clonada; marcas de áudio entre colchetes | Limite por pedido (a documentação cita 2.000 caracteres numa página e mais em outra): o episódio vai em partes e é emendado com o ffmpeg que já usamos |
| **Create Podcast** (`POST /v1/studio/podcasts`): mandamos o texto e ela escreve e grava | Menos trabalho | O roteiro é dela, sem a nossa conferência; a documentação não diz se aceita voz clonada |

Recomendação: **Text to Dialogue com o nosso roteiro**. É o que permite conferir o conteúdo e usar as vozes do curso.

**Produção e entrega.** Um trabalho de áudio por curso (hoje os trabalhos de mídia são por cena e só de vídeo ou voz: precisa de uma tabela própria de extras do curso, com estado, roteiro, arquivos, custo e quem aprovou). Orçamento antes, aprovação, teto de 24 h e modo de demonstração, como no vídeo. Para o aluno: player com velocidade, transcrição (acessibilidade) e download em MP3.

**Custo estimado da voz.** A tabela da ElevenLabs lista US$ 0,08 por mil caracteres para v3 e v4. Um episódio de 10 minutos tem perto de 9 mil caracteres: cerca de **US$ 0,70 por curso**, mais centavos de IA de texto. Para os 50 cursos publicados hoje, algo perto de US$ 40. É estimativa: não há tabela separada para diálogo, e a conta real vem da fatura.

## 4. O que ainda não sabemos

- **Se o diálogo soa natural em português do Brasil.** Os modelos v3 e v4 listam "português" sem a variante brasileira. É o maior risco e só se resolve ouvindo.
- **Duração certa.** Os estudos achados divergem (5 a 15 min em educação médica, 35 a 45 min num curso aberto) e nenhum é do nosso público.
- **Limite por pedido e preço do diálogo** na ElevenLabs: as páginas se contradizem.
- **Termos do NotebookLM** sobre uso comercial do áudio: não achados. Não afeta o plano, porque não usamos o produto do Google.

## 5. Quem faz o quê

| Modelo | Papel |
| --- | --- |
| **Fable** (coordena) | Desenho das peças e dos contratos entre elas, os prompts do roteiro e da conferência, a revisão de cada entrega, a conferência final no navegador e as decisões com o usuário |
| **Opus** | Implementação pesada: banco e migração, tarefas de IA novas, trabalho de áudio no worker, emenda do áudio, tela do aluno (mapa e player) e tela de revisão do roteiro |
| **Sonnet** | Pesquisa (documentação da ElevenLabs e acessibilidade), testes automatizados, documentação e registro jurídico |
| **Haiku** | Levantamentos no código, conferências mecânicas (testes, identificadores de tela, relatório do lote) |

## 6. Etapas

1. **Piloto de escuta (antes de qualquer tela).** Um curso publicado, um roteiro de 2 minutos escrito à mão com os prompts novos, gravado com duas vozes no Text to Dialogue. Custa menos de US$ 1 e responde a dúvida principal. Se não soar natural, testamos outra voz ou outro caminho antes de construir.
2. **Mapa mental.** Tarefa de IA, guarda no curso, tela do aluno e download. Não depende do piloto e pode andar em paralelo.
3. **Podcast.** Roteiro com conferência, tela de revisão, trabalho de áudio, player e transcrição.
4. **Lote.** Gerar para todos os cursos publicados, com orçamento único, teto e conferência por amostra.

## 7. Decisões que são suas

| Decisão | Sugestão |
| --- | --- |
| Duração do episódio | De 8 a 12 minutos por curso, com uma versão curta de 2 minutos como opção |
| Quem fala | O instrutor do curso conduz; a segunda voz é fixa para todos os cursos, para virar identidade do podcast |
| Automático ou com aprovação | Mapa mental automático ao publicar; podcast só com roteiro aprovado por uma pessoa |
| Formatos de download | Mapa em PNG e PDF; áudio em MP3 |
| Aviso de conteúdo gerado por IA | Você disse que não quer aviso no vídeo. No áudio, a decisão fica registrada do mesmo jeito |

## Situação

Atualizado em 22/11/2026. O **mapa mental** e o **podcast** foram implementados (podcast ainda não verificado no navegador; migração `0030_podcast_do_curso` a aplicar).

- O esqueleto (curso, módulos e aulas) sai do documento do curso, sem IA. Todo curso já publicado mostra o mapa na página do curso sem republicar.
- As ideias-chave (2 a 5 por aula, até 60 caracteres) vêm da tarefa de IA `mind_map`, conferidas contra o texto de cada aula, e ficam em `extras.mindMap` no documento, congeladas em cada versão publicada. Fica guardada a lista de ideias por aula, não a árvore inteira.
- No estúdio, o passo "Publicar" tem o bloco para gerar, ver a prévia e aplicar. Ainda não é automático ao publicar (decisão da seção 7).
- O aluno vê a árvore que abre e fecha, com link para cada aula e a lista de tópicos, e baixa em PNG ou pela página de impressão (PDF).
- Clicar num nó leva à aula; não há pergunta sobre o tópico, como no NotebookLM.
- Detalhes, rotas e testes em [implementation-status.md](../implementation-status.md#mapa-mental-2026-11-22).

### Podcast

- Opcional por curso, desligado por padrão, em "Extras do curso" no passo Publicar: duração curta (cerca de 2 a 3 min) ou completa (5 a 7 min), a segunda voz da biblioteca, a pergunta do episódio (opcional) e dois campos livres. A voz que conduz é sempre a do curso (ElevenLabs).
- **Um episódio por curso, em torno de uma pergunta do público** (decisão de 22/11/2026, seção 3): o formato de resumo do curso saiu com cara de aula repartida em falas. A pergunta é a do autor ou a que a IA escolhe, fica guardada no roteiro, é editável na revisão e aparece para o aluno como subtítulo.
- Roteiro em três passos de IA (`podcast_script`): gerar, conferir contra as aulas, reparar (até 2 vezes). Regras conferidas também no código, incluindo os avisos de forma do formato novo (aulas demais, pingue-pongue, recapitulação, sem pergunta); o que sobrar vira aviso na revisão, sem bloquear a aprovação.
- Revisão humana obrigatória numa página própria do estúdio; editar depois de aprovar volta para "a aprovar". Orçamento, aprovação do gasto, teto de 24 h e modo de demonstração como no vídeo.
- Gravação no Text to Dialogue (`eleven_v4`) em partes de até 2.000 caracteres, sem pagar duas vezes a mesma parte, emendada com o volume nivelado. Áudio desatualizado não vai para o aluno.
- O aluno ouve, muda a velocidade, lê a transcrição e baixa o MP3 na página do curso.
- Detalhes em [implementation-status.md](../implementation-status.md#podcast-do-curso-2026-11-22).
