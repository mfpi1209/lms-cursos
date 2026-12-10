# Governança entre agentes: Fable, Opus, Sonnet e Haiku

> Quem faz o quê, quem revisa quem e o que nenhum agente faz sozinho. Vale em dois planos:
> **A. Desenvolvimento** (agentes do Claude Code que mexem neste repositório) e
> **B. Plataforma** (a IA que a DNA Work usa em produção para escrever, dirigir e avaliar cursos).
>
> Versão 1 · 2026-12-09 · dono: Marcelo (DNA Work). Mudanças nesta política passam por ele.

---

## 1. Princípios

1. **Quem escreve não aprova a si mesmo.** Toda mudança de impacto tem um revisor diferente do autor, de preferência de outro nível de modelo.
2. **O modelo mais barato que mantém a qualidade, medido.** Ninguém troca um modelo por outro mais barato "porque parece suficiente": troca depois de uma avaliação com casos reais (seção 6).
3. **Gasto e produção são do dono.** Nenhum agente gera mídia paga, faz deploy, publica curso, roda migração em produção ou dá push na `main` sem uma aprovação explícita do Marcelo para aquela ação.
4. **Escala por risco, não por hábito.** Tarefa mecânica fica no Haiku; tarefa com especificação clara, no Sonnet; desenho e execução de mudanças que cruzam pacotes, no Opus; a última palavra em decisões de alto impacto, no Fable.
5. **Tudo rastreável.** Cada entrega diz qual agente fez, qual revisou e o que foi verificado (testes, typecheck, prévia).

---

## 2. Os quatro papéis

| Agente | Modelo (ID atual) | Preço por 1M tokens (entrada / saída) | Papel | Quando entra |
|---|---|---|---|---|
| **Fable** | `claude-fable-5-2` | US$ 8 / 40 | **Arquiteto e revisor independente.** Decide arquitetura, revisa o que é caro errar e dá o veredito final de planos | Mudança no motor de vídeo (montagem, provedores, custo), nos fluxos pagos, nas migrações de banco ou na política de modelos; revisão final de planos; desempate entre Opus e Sonnet |
| **Opus** | `claude-opus-5-5` | US$ 4 / 20 | **Engenheiro principal e orquestrador.** Planeja, divide o trabalho, implementa o que cruza pacotes e integra o resultado | Padrão da sessão principal; mudanças no motor, no estúdio e na IA da plataforma; coordenação dos outros agentes |
| **Sonnet** | `claude-sonnet-5-5` | US$ 2 / 10 | **Implementador.** Executa tarefas com especificação fechada | Ajustes de tela do estúdio, testes, textos e prompts já decididos, documentação, scripts de medição |
| **Haiku** | `claude-haiku-5-5` | US$ 0,10 / 0,50 | **Verificador e buscador.** Faz o trabalho mecânico e confere | Buscas no código, rodar typecheck e testes, conferir snapshots, checklists, levantar números de logs e legendas |

Os preços são da tabela pública da Anthropic (consultada em 2026-12) e servem para comparar níveis. A fatura é a fonte de verdade.

---

## 3. Plano A: desenvolvimento (agentes do Claude Code)

Os agentes estão definidos em [`.claude/agents/`](../.claude/agents/):

| Arquivo | Modelo | Ferramentas | Pode editar? |
|---|---|---|---|
| `arquiteto-revisor.md` | fable | leitura, busca, Bash só para ler e testar | **Não.** Revisa e recomenda |
| `engenheiro-motor.md` | opus | todas | Sim |
| `implementador.md` | sonnet | todas | Sim, só no escopo recebido |
| `verificador.md` | haiku | leitura, busca, Bash | **Não.** Confere e relata |

### 3.1 Fluxo padrão de uma mudança

```
Pedido do Marcelo
   │
   ▼
Opus (sessão principal) ── planeja, quebra em tarefas, escolhe quem faz
   │
   ├── tarefa mecânica ............ Haiku (verificador)
   ├── tarefa com spec fechada .... Sonnet (implementador)
   └── tarefa que cruza pacotes ... Opus (engenheiro-motor ou a própria sessão)
   │
   ▼
Verificação: Haiku roda typecheck + testes e confere o checklist
   │
   ▼
Revisão: alto impacto? ── sim ─► Fable (arquiteto-revisor) ─► veredito
   │                                                        (aprova / pede ajuste)
   não
   │
   ▼
Opus integra e apresenta ao Marcelo ─► aprovação explícita ─► commit / PR / deploy
```

### 3.2 O que é "alto impacto" (revisão do Fable obrigatória)

- Qualquer mudança em `packages/media` que mude o vídeo gerado ou o custo (montagem, pausas, provedores, preços, hashes de cena).
- Mudança no cálculo de "vídeo desatualizado" ou de orçamento (arrisca marcar vídeos prontos para refazer, pagando).
- Prompts de sistema que mudam o conteúdo gerado (`instructionsVersion`), regras de direção e de avaliação.
- Migração de banco, autenticação, permissões, matrícula e certificado.
- Mudança na política de modelos (plano B).

### 3.3 Escalonamento

Haiku → Sonnet → Opus → Fable. Um agente sobe o problema quando:
- a tarefa saiu do escopo recebido;
- dois testes ou duas tentativas seguidas falharam pelo mesmo motivo;
- a correção exige mudar um contrato (schema, API, hash, formato de dados);
- há dúvida sobre gasto, produção ou dados de alunos.

Fable e Opus discordando: o Marcelo decide, com as duas posições resumidas lado a lado.

### 3.4 O que nenhum agente faz sozinho

Cada uma destas ações precisa de aprovação explícita do Marcelo, uma por vez:
- gerar vídeo, voz, imagem ou qualquer mídia paga (inclui `ALLOW_PAID_PROVIDERS=1`);
- commit, push, PR, merge na `main` e deploy;
- acessar produção (banco, painel, `cursos.dnawork.ai`) além de leitura;
- publicar ou alterar curso publicado;
- criar conta, mexer em segredos ou ler `.env`.

---

## 4. Plano B: a IA da plataforma (produção)

Hoje toda tarefa de IA da plataforma usa **um único modelo** (`ANTHROPIC_MODEL`, padrão `claude-opus-5-5`), com profundidade (`effort`) por tarefa. Cada chamada já leva o nome da tarefa (`task`), então o roteamento por tarefa cabe sem mudar a arquitetura (ver `packages/ai/src/registry.ts`).

### 4.1 Matriz por tarefa

"Hoje" é o que roda. "Candidato" só entra depois de passar na avaliação da seção 6.

| Tarefa (`task`) | O que faz | Hoje | Candidato | Por quê |
|---|---|---|---|---|
| `outline` | Propõe objetivos, módulos e aulas | Opus · high | **Opus · high** (fica) | Decisão de desenho, erra caro |
| `lesson` | Escreve cenas, decisões e falas | Opus · high | **Opus · high** (fica) | É o conteúdo que o aluno vê |
| `revise_lesson` | Reescreve uma aula a pedido do autor | Opus · high | **Opus · high** (fica) | Mexe no conteúdo aprovado |
| `scene_variations` | Variações de uma cena | Opus · high | Sonnet · high | Parte de um texto já aprovado |
| `scene_direction` | Planos, gestos, cartões | Opus · high | Sonnet · high | Regras explícitas e validador; volume alto |
| `evaluate_lesson` | Revisora de qualidade do texto | Opus · medium | **Fable · high** antes de publicar; Opus · medium no dia a dia | Revisor diferente do autor (o autor é Opus) |
| `evaluate_video` | Confere quadros e métricas do vídeo | Opus · low | Sonnet · low | Checklist visual com métricas prontas |
| `assistant_turn` | Entende o pedido do autor no estúdio | Opus · low | Sonnet · low | Rotear pedido; precisa ser rápido |
| `mind_map` | Ideias do mapa mental | Opus · low | Haiku | Extração do que já está no curso |
| `podcast_script` | Roteiro do podcast | Opus · medium | **Opus · medium** (fica) | Texto longo e falado |
| `podcast_script_check` | Confere o roteiro | Opus · low | Haiku | Checklist objetivo |
| `*_repair` | Refaz uma resposta que não validou | igual à tarefa | igual à tarefa | O conserto usa o mesmo modelo do original |

### 4.2 Regras do roteamento

- Ligar o roteamento por tarefa é uma mudança de alto impacto (3.2): passa pela avaliação, pelo Fable e pelo Marcelo.
- O padrão continua Opus: tarefa sem regra explícita cai no Opus.
- Toda resposta guarda `provider`, `model`, `latencyMs` e `costUsd` (isso já existe). A troca de modelo de uma tarefa é comparada por **custo por tarefa concluída**, não por chamada: uma resposta barata que precisa de conserto não é barata.
- O fallback entre fornecedores (`AI_FALLBACK_PROVIDER`) segue só para erro transitório, nunca para recusa ou erro de formato.
- **Pré-requisitos para usar o Fable em produção:** a organização na Anthropic precisa de retenção de dados de 30 dias (o Fable não roda sob retenção zero sem autorização), e o adaptador precisa tratar a parada por recusa (`stop_reason: "refusal"`) com o recurso de modelo reserva do lado do servidor. Hoje o adaptador não faz isso, então é uma tarefa do engenheiro-motor antes de qualquer tarefa ir para o Fable.
- Sonnet e Haiku entram pelo mesmo adaptador (`packages/ai/src/anthropic.ts`); os preços já estão em `packages/ai/src/pricing.ts`, menos o do Fable (`claude-fable-5-2`: US$ 8 / 40), que precisa ser acrescentado junto com o roteamento.

---

## 5. Papéis no plano de correção dos vídeos

O plano em [docs/planos/naturalidade-dos-videos.md](planos/naturalidade-dos-videos.md) usa estes papéis em cada passo (coluna "Quem").

---

## 6. Como um modelo ganha uma tarefa

1. **Casos reais:** 20 a 40 entradas reais da tarefa, tiradas de cursos existentes, sem dados pessoais de alunos.
2. **Régua:** os critérios que já existem (validador da aula, avaliador de texto e de vídeo) e uma leitura humana de uma amostra.
3. **Rodada:** o modelo atual e o candidato, na mesma entrada. Custo da rodada estimado antes e aprovado pelo Marcelo.
4. **Decisão:** o candidato só entra se empatar ou ganhar na régua e baixar o custo por tarefa concluída. O resultado fica registrado em `docs/decisions.md`.

---

## 7. Registro

Cada entrega relevante registra, no PR ou no documento do plano:

```
Autor: <agente> · Revisor: <agente> · Verificação: <typecheck/testes/prévia>
Aprovação do dono: <sim, data> para <ação: commit / PR / deploy / gasto>
```
