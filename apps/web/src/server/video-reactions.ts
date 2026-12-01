import { DomainError } from '@lms/db';
import { KeyedLimiter } from '@/lib/auth-access';

/*
 * Limite das marcações de "joinha" (gostei / não gostei) nos vídeos: em memória do processo, como os da integração
 * (o web roda com 1 réplica; reiniciar zera a contagem). 60 marcações por minuto por pessoa barram cliques automáticos
 * sem atrapalhar quem troca de ideia.
 */
export const VIDEO_REACTION_RATE = { max: 60, windowMs: 60_000 } as const;

let limiter = new KeyedLimiter(VIDEO_REACTION_RATE.max, VIDEO_REACTION_RATE.windowMs);

/** Lança `RATE_LIMITED` (429) quando a pessoa passou do limite. */
export function takeVideoReactionSlot(userId: string): void {
  if (!limiter.take(userId)) throw new DomainError('RATE_LIMITED', 'Muitas marcações em pouco tempo. Espere um minuto e tente de novo.', { retryAfterSeconds: 60 });
}

/** Só para testes. */
export function resetVideoReactionLimiter(): void {
  limiter = new KeyedLimiter(VIDEO_REACTION_RATE.max, VIDEO_REACTION_RATE.windowMs);
}
