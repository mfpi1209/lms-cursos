/**
 * Termo de autorização de uso de rosto e voz para o apresentador real (tela de captura do estúdio).
 *
 * RASCUNHO: o texto ainda não passou pelo jurídico (ver `docs/legal/pendencias.md`, seção 14). Qualquer mudança no
 * texto pede uma `version` nova: cada captura guarda a versão e o sha256 do texto aceito, e o servidor recusa um aceite
 * dado sobre uma versão que não é a atual.
 */
export const PRESENTER_CONSENT_TERM = {
  version: '2026-11-22-rascunho-2',
  title: 'Autorização de uso de imagem e voz',
  paragraphs: [
    'Autorizo a instituição responsável por este estúdio a usar as fotos do meu rosto e a gravação da minha voz enviadas nesta tela para criar um apresentador digital (imagem e voz geradas por inteligência artificial) que apresenta vídeos e podcasts educacionais da instituição.',
    'Sei que rosto e voz são dados pessoais sensíveis. Eles ficam guardados na plataforma da instituição, com acesso restrito à equipe que produz os vídeos.',
    'Para gerar o apresentador, as fotos e a gravação serão enviadas a fornecedores de geração de avatar e de voz (hoje, HeyGen e ElevenLabs), que podem tratar esses dados fora do Brasil. Esse envio acontece em etapa posterior e separada desta tela.',
    'Os vídeos feitos com o apresentador digital levam o aviso de que os apresentadores são gerados por inteligência artificial.',
    'A roupa, o cabelo, a maquiagem e a luz do apresentador digital podem ser ajustados. O rosto, o corpo, o tom de pele e a idade não são alterados. Cada visual é aprovado por mim antes de ser usado.',
    'Posso retirar esta autorização a qualquer momento, pedindo à equipe do estúdio. Com a retirada, as fotos, a gravação e este registro são apagados da plataforma. O que acontece com vídeos já publicados é combinado com a instituição.',
    'Declaro que sou a pessoa das fotos e da voz e que tenho 18 anos ou mais; ou, se o registro for feito por outra pessoa da equipe, que ela o faz em meu nome e com a minha autorização.',
  ],
} as const;

/** Texto exato sobre o qual o sha256 é calculado (parágrafos separados por linha em branco). */
export const presenterConsentText = (): string => PRESENTER_CONSENT_TERM.paragraphs.join('\n\n');

/**
 * Versão anterior, sem o parágrafo do ajuste de visual. Continua autorizando o envio a fornecedores (o texto do
 * terceiro parágrafo é o mesmo).
 */
export const PRESENTER_CONSENT_PREVIOUS_VERSION = '2026-11-22-rascunho-1';

/**
 * Versões do termo cujo texto autoriza enviar as fotos e a voz a fornecedores de avatar e de voz (o terceiro
 * parágrafo). A geração no HeyGen e no ElevenLabs só começa para capturas aceitas sobre uma destas versões: um termo
 * futuro que não fale de fornecedor não entra aqui.
 */
export const PROVIDER_SHARING_TERM_VERSIONS: readonly string[] = [PRESENTER_CONSENT_PREVIOUS_VERSION, PRESENTER_CONSENT_TERM.version];

/**
 * Versões sob as quais a produção do visual (roupa, cabelo, maquiagem e luz) é permitida. Inclui a anterior, que não
 * fala de ajuste de visual: a pessoa aprova cada visual antes de ele ser usado, e essa aprovação é registrada (quem na
 * equipe marcou, quando, com quais opções e sobre qual versão do termo; `chooseStyling` em
 * `apps/web/src/server/presenter-generation.ts`). A CONFIRMAR com o jurídico (`docs/legal/pendencias.md`, seção 14):
 * se a aprovação registrada de cada visual basta para quem aceitou a versão anterior, ou se é preciso um novo aceite.
 */
export const STYLING_TERM_VERSIONS: readonly string[] = PROVIDER_SHARING_TERM_VERSIONS;
