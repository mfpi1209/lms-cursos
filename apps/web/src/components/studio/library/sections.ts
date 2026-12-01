import type { TemplateKind } from '@lms/course-schema';

/**
 * Seções da biblioteca de modelos, cada uma na sua página (`/estudio/modelos/<slug>`). Sem 'use client': serve às
 * páginas (servidor) e às telas.
 */
export interface LibrarySection {
  kind: TemplateKind;
  slug: string;
  /** o que há na seção (uma frase) */
  hint: string;
}

export const LIBRARY_BASE = '/estudio/modelos';
/** apresentadores reais (fotos e voz de uma pessoa que autorizou): não são modelos da biblioteca, têm tabela própria */
export const REAL_PRESENTERS_PATH = `${LIBRARY_BASE}/apresentadores`;
export const NEW_REAL_PRESENTER_PATH = `${REAL_PRESENTERS_PATH}/novo`;
/** página de um apresentador real: gerar o avatar e a voz, acompanhar e apagar o que foi gerado */
export const realPresenterPath = (captureId: string) => `${REAL_PRESENTERS_PATH}/${captureId}`;
export const NEW_INSTRUCTOR_PATH = `${LIBRARY_BASE}/instrutores/novo`;

/** Ordem das seções no índice. */
export const LIBRARY_SECTIONS: LibrarySection[] = [
  { kind: 'kit', slug: 'kits', hint: 'Combinações prontas de estúdio, instrutor, voz, marca e direção, para usar inteiras num curso.' },
  { kind: 'presenter', slug: 'instrutores', hint: 'Instrutores fictícios com o kit de câmeras de cada estúdio.' },
  { kind: 'studio', slug: 'estudios', hint: 'Cenários aprovados, com a descrição usada nos pedidos de câmera e as zonas.' },
  { kind: 'voice', slug: 'vozes', hint: 'Vozes escolhidas, com amostra de uma narração já produzida.' },
  { kind: 'branding', slug: 'marca', hint: "Marca d'água e vinheta. Sem slogan: a marca nunca inventa frase." },
  { kind: 'direction', slug: 'direcao', hint: 'Layout dos cartões e regras de câmera, letreiro e pergunta a seguir.' },
  { kind: 'learner', slug: 'alunos-de-teste', hint: 'Perfis fictícios do público que fazem o curso e dizem o que acharam. Simulação por regras, sem IA e sem custo.' },
  { kind: 'knowledge', slug: 'regras', hint: 'O que aprendemos montando os cursos: regras para roteiro, fala, vídeo, câmera, marca e custo.' },
];

export const sectionBySlug = (slug: string): LibrarySection | undefined => LIBRARY_SECTIONS.find((s) => s.slug === slug);
export const sectionPath = (kind: TemplateKind): string => `${LIBRARY_BASE}/${LIBRARY_SECTIONS.find((s) => s.kind === kind)!.slug}`;
