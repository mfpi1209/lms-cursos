import type { JobStatus, PublicJob } from './types';

export const usd = (v: number | null | undefined) => `US$ ${(v ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const pct = (share: number) => `${Math.round(share * 100)}%`;

/** "1 min 05 s" / "42 s" para durações curtas (planos, tomadas). */
export function seconds(v: number): string {
  const s = Math.max(0, Math.round(v));
  if (s < 60) return `${s} s`;
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

/** Instante na linha do tempo do episódio: "0:42". */
export function clock(v: number): string {
  const s = Math.max(0, Math.floor(v));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Produção que ainda ocupa a vaga do curso. */
export const OPEN_STATUSES = new Set<JobStatus>(['queued', 'running', 'awaiting_approval']);
/** Produção em que o servidor está trabalhando (a tela se atualiza sozinha). */
export const WORKING_STATUSES = new Set<JobStatus>(['queued', 'running']);

export const STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Na fila',
  running: 'Em andamento',
  awaiting_approval: 'Esperando a aprovação do vídeo',
  succeeded: 'Pronto',
  failed: 'Parou com erro',
  canceled: 'Cancelada',
};

/** Fase da produção em palavras simples. */
export function phaseLabel(job: PublicJob): string {
  switch (job.phase) {
    case 'waiting':
      return job.stage === 'video' ? 'Na fila para gerar o vídeo' : job.stage === 'edit' ? 'Na fila para remontar' : 'Na fila para gravar o áudio';
    case 'recording':
      return `Gravando o áudio: ${job.parts.recorded} de ${job.parts.total} ${job.parts.total === 1 ? 'parte' : 'partes'}`;
    case 'planning':
      return 'Calculando os cortes';
    case 'preview':
      return 'Montando a prévia';
    case 'review':
      return 'Esperando a sua aprovação do vídeo';
    case 'submitting':
      return 'Enviando as tomadas';
    case 'generating':
      return `Gerando o vídeo no HeyGen: ${job.takes.completed} de ${job.takes.total} ${job.takes.total === 1 ? 'tomada pronta' : 'tomadas prontas'}`;
    case 'editing':
      return 'Montando o episódio';
    case 'done':
      return 'Pronto';
    case 'failed':
      return 'Parou com erro';
    case 'canceled':
      return 'Cancelada';
    default:
      return 'Em andamento';
  }
}

/** A produção é ensaio/simulada? Texto curto para os selos. */
export function rehearsalLabel(job: Pick<PublicJob, 'rehearsal' | 'simulated'>): string | null {
  if (job.rehearsal) return 'Ensaio: cartões no lugar dos apresentadores';
  if (job.simulated) return 'Simulado: nada foi cobrado';
  return null;
}
