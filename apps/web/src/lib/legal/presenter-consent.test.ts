import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PRESENTER_CONSENT_PREVIOUS_VERSION, PRESENTER_CONSENT_TERM, PROVIDER_SHARING_TERM_VERSIONS, presenterConsentText, STYLING_TERM_VERSIONS } from './presenter-consent';

/** Termo de autorização do apresentador real: versão atual, parágrafo do ajuste de visual e as listas de versões. */
describe('termo de autorização do apresentador real', () => {
  it('versão atual é a rascunho-2, com o parágrafo do ajuste de visual', () => {
    expect(PRESENTER_CONSENT_TERM.version).toBe('2026-11-22-rascunho-2');
    const visual = PRESENTER_CONSENT_TERM.paragraphs.find((p) => /roupa, o cabelo, a maquiagem e a luz/.test(p));
    expect(visual).toBeDefined();
    expect(visual).toMatch(/rosto, o corpo, o tom de pele e a idade não são alterados/);
    expect(visual).toMatch(/Cada visual é aprovado por mim antes de ser usado/);
    expect(presenterConsentText()).toContain(visual!);
    // o texto do envio a fornecedor continua o mesmo
    expect(PRESENTER_CONSENT_TERM.paragraphs.some((p) => /HeyGen e ElevenLabs/.test(p))).toBe(true);
  });

  it('a versão anterior e a atual autorizam o envio a fornecedor e a produção do visual', () => {
    expect(PRESENTER_CONSENT_PREVIOUS_VERSION).toBe('2026-11-22-rascunho-1');
    expect([...PROVIDER_SHARING_TERM_VERSIONS]).toEqual(['2026-11-22-rascunho-1', '2026-11-22-rascunho-2']);
    expect([...STYLING_TERM_VERSIONS]).toEqual(['2026-11-22-rascunho-1', '2026-11-22-rascunho-2']);
    expect(PROVIDER_SHARING_TERM_VERSIONS).not.toContain('termo-qualquer');
  });

  it('o sha256 do texto muda com o parágrafo novo (cada aceite guarda o texto que viu)', () => {
    const now = createHash('sha256').update(presenterConsentText()).digest('hex');
    const withoutVisual = PRESENTER_CONSENT_TERM.paragraphs.filter((p) => !/roupa, o cabelo/.test(p)).join('\n\n');
    expect(now).not.toBe(createHash('sha256').update(withoutVisual).digest('hex'));
  });
});
