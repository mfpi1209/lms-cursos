# Piloto de escuta do podcast: resultado

Nota de 22/11/2026. Complementa [mapa-mental-e-podcast.md](mapa-mental-e-podcast.md), etapa 1. Quatro gravações de cerca de 2 minutos sobre a aula 1 de "Minha primeira vaga", feitas no recurso de diálogo da ElevenLabs (`POST /v1/text-to-dialogue`). Os arquivos e os roteiros estão em `podcast-cursos/_trabalho/piloto-escuta/`. Quem avaliou foi o usuário, ouvindo; o assistente não ouve áudio e só mediu duração e volume.

## O que foi testado

| Versão | Roteiro | Vozes | Modelo | Avaliação do usuário |
| --- | --- | --- | --- | --- |
| 1 | Escrito "certinho", frases de texto | Ana Dias (voz do curso) e Gabriel | `eleven_v3` | "Precisa ser mais natural" |
| 2 | Reescrito como fala | Ana Alice e Guilherme (vozes casuais) | `eleven_v4` | Não escolhida |
| 3 | Reescrito como fala | Ana Alice e Guilherme | `eleven_v3`, estabilidade 0,35 | Não escolhida |
| **4** | **Reescrito como fala** | **Ana Dias (voz do curso) e Gabriel** | **`eleven_v4`** | **Escolhida** |

O modelo `eleven_v3_conversational` aparece na conta, mas o recurso de diálogo o recusa (erro 400, sem cobrança).

## A receita que ficou

- **Modelo:** `eleven_v4`, com `language_code: "pt"` e os ajustes padrão. É também o que a documentação da ElevenLabs recomenda para diálogo e para vozes da biblioteca.
- **Vozes:** a voz do próprio curso conduz; a segunda voz é o Gabriel. A voz do curso funcionou mesmo sendo classificada pela ElevenLabs como "formal, de narração". A diferença entre a versão 1 e a 4 veio do roteiro e do modelo, não da troca de voz.
- **Roteiro como fala, não como texto:**
  - falas curtas, com trocas rápidas ("Tá, mas tipo o quê?", "Dá um exemplo, vai.");
  - marcas de oralidade: "ó", "peraí", "tipo", "né", "cê", "pra";
  - uma interrupção no meio da frase (travessão no fim da fala cortada e `[jumping in]` na seguinte);
  - hesitação com reticências; uma ou outra palavra em maiúsculas para ênfase;
  - poucas marcas de reação, em inglês e entre colchetes: `[laughs]`, `[curious]`, `[thoughtful]`;
  - a segunda voz discorda de verdade no começo e muda de ideia ao longo da conversa;
  - ninguém diz o próprio nome;
  - tudo o que é afirmado vem do texto da aula.
- **Tamanho por pedido:** até 2.000 caracteres. Um episódio vai em partes, emendadas depois.

## Custo medido

O cabeçalho `character-cost` da ElevenLabs devolveu 648 créditos para 1.619 caracteres e 718 para 1.796: **0,4 crédito por caractere de roteiro**, nos dois modelos. O piloto inteiro gastou 2.802 créditos.

Projeção, a confirmar na prática: um episódio de 10 minutos (perto de 9 mil caracteres) custaria cerca de 3.600 créditos. O plano atual da conta (starter) tem 147.644 créditos por mês, dos quais 77.792 já estavam usados no dia do piloto. **Os 50 cursos publicados, a 10 minutos cada, pedem perto de 180 mil créditos: mais do que um mês inteiro do plano atual**, sem contar a narração dos vídeos, que usa a mesma cota. Fazer todos pede lote em mais de um mês, episódios mais curtos ou um plano maior.

## O que o piloto não respondeu

- Se a naturalidade se mantém num episódio de 10 minutos emendado de várias partes (a emenda pode marcar a troca).
- Se um roteiro escrito pela IA, e não à mão, chega ao mesmo nível.
- Como fica com a voz clonada de um apresentador real.
