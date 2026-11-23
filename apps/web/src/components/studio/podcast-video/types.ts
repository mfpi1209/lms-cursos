import type { PodcastVideoCutStats, PodcastVideoMethod, PodcastVideoShot, PodcastVideoWideSource } from '@lms/course-schema';

/** Formatos que as rotas `/api/courses/[courseId]/podcast-video/**` devolvem (datas chegam como texto). */

export interface PresenterOption {
  key: string;
  name: string;
  pronoun: 'she' | 'he' | 'they';
  real: boolean;
  captureId?: string;
  voice: { provider: string; voiceId: string; voiceName: string };
  looks: Array<{ lookId: string; label: string; previewUrl?: string }>;
  usable: boolean;
  reason?: string;
}

export interface PresenterChoice {
  key: string;
  lookId: string;
}

export interface Options {
  reactions: boolean;
  aiNotice: boolean;
  titleCard: boolean;
  resolution: '720p' | '1080p';
}

export interface Choice {
  presenters: { A: PresenterChoice | null; B: PresenterChoice | null };
  method: PodcastVideoMethod;
  wide: PodcastVideoWideSource;
  options: Options;
  rehearsal: boolean;
}

export type JobStatus = 'queued' | 'running' | 'awaiting_approval' | 'succeeded' | 'failed' | 'canceled';

export interface VideoQuoteSnapshot {
  takeSeconds: number;
  wideBankSeconds: number;
  videoUsd: number;
  wideUsd: number;
  totalUsd: number;
  computedAt: string;
}

export interface PublicJob {
  id: string;
  status: JobStatus;
  stage: 'audio' | 'video' | 'edit';
  phase: string;
  scriptHash: string;
  simulated: boolean;
  rehearsal: boolean;
  method: PodcastVideoMethod;
  wide: PodcastVideoWideSource;
  options: Options;
  seed: number;
  presenters: { A: { name: string; real: boolean; lookLabel: string | null }; B: { name: string; real: boolean; lookLabel: string | null } };
  totalChars: number;
  chargedChars: number;
  costEstimatedUsd: number | null;
  costActualUsd: number | null;
  creditsActual: number | null;
  parts: { total: number; recorded: number; reused: number };
  takes: { total: number; completed: number; failed: number; reused: number; seconds: number };
  wideClips: { total: number; completed: number };
  audio: { masterAssetId: string; durationSeconds: number; captionsAssetId: string | null; turns: number } | null;
  cut: { seed: number; duration: number; shots: PodcastVideoShot[]; stats: PodcastVideoCutStats; notes: string[] } | null;
  previewAssetId: string | null;
  videoQuote: VideoQuoteSnapshot | null;
  videoApproval: { by: string; at: string; usd: number } | null;
  edits: number;
  outputAssetId: string | null;
  durationSeconds: number | null;
  lastError: string | null;
  resumable: boolean;
  approvedAt: string;
  createdAt: string;
  finishedAt: string | null;
  updatedAt: string;
}

export interface ScriptSummary {
  state: 'none' | 'pending' | 'approved';
  hash: string | null;
  chars: number;
  estimatedSeconds: number;
  titulo: string;
  pergunta: string | null;
  lines: number;
}

export interface StudioData {
  mode: 'demo' | 'real';
  simulation: boolean;
  script: ScriptSummary;
  presenters: PresenterOption[];
  suggestion: { A: PresenterChoice | null; B: PresenterChoice | null };
  jobs: PublicJob[];
  prices: { elevenLabsUsdPer1kChars: number; heygenUsdPerSecond: number; heygenCinematicUsdPerSecond: number };
}

export interface BudgetCheck {
  limitUsd: number | null;
  spentUsd: number;
  addUsd: number;
  remainingUsd: number | null;
  exceeded: boolean;
}

export interface Quote {
  audioUsd: number;
  videoEstimateUsd: number;
  wideEstimateUsd: number;
  totalEstimateUsd: number;
  chargedChars: number;
  totalChars: number;
  parts: number;
  reusedParts: number;
  estimatedSeconds: number;
  takeSeconds: number;
  stats: PodcastVideoCutStats;
  scriptHash: string;
  mode: 'demo' | 'real';
  simulated: boolean;
  rehearsal: boolean;
  aiNoticeForced: boolean;
  options: Options;
  presenters: { A: { name: string; real: boolean; lookLabel: string | null }; B: { name: string; real: boolean; lookLabel: string | null } };
  budget: BudgetCheck | null;
  budgetTotal: BudgetCheck | null;
}
