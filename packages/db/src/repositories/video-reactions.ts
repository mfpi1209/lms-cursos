import { and, eq, sql } from 'drizzle-orm';
import { allLessons, type AnyNode } from '@lms/course-schema';
import type { DbOrTx } from '../client';
import { DomainError } from '../errors';
import { newId } from '../ids';
import * as s from '../schema';
import type { VideoReactionValue } from '../schema/learning';
import { getEnrollmentWithVersion } from './learning';

/*
 * "Joinha" nos vídeos: o aluno marca gostei / não gostei numa cena com vídeo. Uma marcação por pessoa por cena do
 * curso (usuário + curso + aula + cena); trocar sobrescreve, desmarcar apaga. O aluno só lê as próprias marcações;
 * o estúdio só recebe números agrupados (`courseReactionSummary`), nunca quem reagiu.
 */

export const VIDEO_REACTION_VALUES = ['up', 'down'] as const satisfies readonly VideoReactionValue[];

export interface OwnVideoReaction {
  lessonId: string;
  nodeId: string;
  value: VideoReactionValue;
}

/** A cena tem vídeo para o aluno? Mesma regra do player (`videoMediaOf`): cena, conteúdo, decisão ou retorno com `media` de vídeo. */
export function nodeHasVideo(node: AnyNode | undefined): boolean {
  if (!node) return false;
  if (node.type !== 'scenario' && node.type !== 'content' && node.type !== 'choice' && node.type !== 'consequence') return false;
  return node.media?.kind === 'video' && !!node.media.assetId;
}

/** Hash da gravação da cena (`media.generatedFrom.sceneHash`), quando o vídeo foi gerado pela plataforma. */
export function sceneHashOf(node: AnyNode | undefined): string | null {
  if (!node || !('media' in node)) return null;
  const media = (node as { media?: { generatedFrom?: { sceneHash?: string } } }).media;
  return media?.generatedFrom?.sceneHash ?? null;
}

/** Matrícula do próprio aluno, não cancelada. Estranho ao dono: 404 (não revela que existe). */
async function ownActiveEnrollment(db: DbOrTx, input: { enrollmentId: string; userId: string }) {
  const enr = await getEnrollmentWithVersion(db, input.enrollmentId);
  if (!enr || enr.enrollment.userId !== input.userId) throw new DomainError('NOT_FOUND', 'Matrícula não encontrada');
  if (enr.enrollment.status === 'canceled') throw new DomainError('FORBIDDEN', 'Esta matrícula foi cancelada.');
  return enr;
}

/** As marcações do aluno neste curso (todas as cenas, mesmo as que saíram da versão: o player só mostra as que existem). */
export async function listOwnReactions(db: DbOrTx, input: { enrollmentId: string; userId: string }): Promise<OwnVideoReaction[]> {
  const enr = await ownActiveEnrollment(db, input);
  return db
    .select({ lessonId: s.videoReactions.lessonId, nodeId: s.videoReactions.nodeId, value: s.videoReactions.value })
    .from(s.videoReactions)
    .where(and(eq(s.videoReactions.userId, input.userId), eq(s.videoReactions.courseId, enr.enrollment.courseId)));
}

/**
 * Grava, troca ou remove (`value: null`) a marcação de uma cena. Confere que a aula e a cena existem na versão da
 * matrícula e que a cena tem vídeo. Guarda a versão e o hash da gravação vistos agora. Idempotente.
 */
export async function setReaction(
  db: DbOrTx,
  input: { enrollmentId: string; userId: string; lessonId: string; nodeId: string; value: VideoReactionValue | null },
): Promise<{ lessonId: string; nodeId: string; value: VideoReactionValue | null }> {
  if (input.value !== null && !(VIDEO_REACTION_VALUES as readonly string[]).includes(input.value)) throw new DomainError('VALIDATION', 'Opinião inválida');
  const enr = await ownActiveEnrollment(db, input);
  const lesson = allLessons(enr.document).find((l) => l.id === input.lessonId);
  if (!lesson) throw new DomainError('NOT_FOUND', 'Esta aula não existe na versão do seu curso');
  const node = lesson.graph.nodes.find((n) => n.id === input.nodeId);
  if (!node) throw new DomainError('NOT_FOUND', 'Esta cena não existe na versão do seu curso');
  if (!nodeHasVideo(node)) throw new DomainError('VALIDATION', 'Esta cena não tem vídeo');
  const key = and(eq(s.videoReactions.userId, input.userId), eq(s.videoReactions.courseId, enr.enrollment.courseId), eq(s.videoReactions.lessonId, input.lessonId), eq(s.videoReactions.nodeId, input.nodeId));
  if (input.value === null) {
    await db.delete(s.videoReactions).where(key);
    return { lessonId: input.lessonId, nodeId: input.nodeId, value: null };
  }
  const now = new Date();
  const sceneHash = sceneHashOf(node);
  await db
    .insert(s.videoReactions)
    .values({
      id: newId('vre'),
      workspaceId: enr.course.workspaceId,
      userId: input.userId,
      courseId: enr.enrollment.courseId,
      enrollmentId: enr.enrollment.id,
      lessonId: input.lessonId,
      nodeId: input.nodeId,
      courseVersionId: enr.enrollment.courseVersionId,
      sceneHash,
      value: input.value,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [s.videoReactions.userId, s.videoReactions.courseId, s.videoReactions.lessonId, s.videoReactions.nodeId],
      set: { value: input.value, courseVersionId: enr.enrollment.courseVersionId, sceneHash, enrollmentId: enr.enrollment.id, updatedAt: now },
    });
  return { lessonId: input.lessonId, nodeId: input.nodeId, value: input.value };
}

export interface SceneReactionCount {
  lessonId: string;
  nodeId: string;
  /** gravação da cena em que estas opiniões foram dadas (`null` = desconhecida) */
  sceneHash: string | null;
  up: number;
  down: number;
}

export interface CourseReactionSummary {
  /** contagens por cena e gravação (uma cena regravada aparece em mais de uma linha) */
  scenes: SceneReactionCount[];
  /** pessoas diferentes que reagiram a alguma cena do curso */
  reactors: number;
  /** pessoas diferentes que reagiram a cenas FORA de `liveScenes` (as que saíram do curso) */
  removedReactors: number;
}

/**
 * Números agrupados das opiniões de um curso, para o estúdio. Só contagens: nenhum id, nome ou e-mail de quem reagiu.
 * Sempre com o workspace no filtro (outro workspace lê zero). `liveScenes` = as cenas que existem hoje no curso.
 */
export async function courseReactionSummary(db: DbOrTx, input: { workspaceId: string; courseId: string; liveScenes?: Array<{ lessonId: string; nodeId: string }> }): Promise<CourseReactionSummary> {
  const scope = and(eq(s.videoReactions.workspaceId, input.workspaceId), eq(s.videoReactions.courseId, input.courseId));
  const rows = await db
    .select({
      lessonId: s.videoReactions.lessonId,
      nodeId: s.videoReactions.nodeId,
      sceneHash: s.videoReactions.sceneHash,
      up: sql<number>`count(*) filter (where ${s.videoReactions.value} = 'up')::int`,
      down: sql<number>`count(*) filter (where ${s.videoReactions.value} = 'down')::int`,
    })
    .from(s.videoReactions)
    .where(scope)
    .groupBy(s.videoReactions.lessonId, s.videoReactions.nodeId, s.videoReactions.sceneHash);
  const [all] = await db.select({ n: sql<number>`count(distinct ${s.videoReactions.userId})::int` }).from(s.videoReactions).where(scope);
  const live = input.liveScenes ?? [];
  const outside = live.length
    ? sql`not ((${s.videoReactions.lessonId}, ${s.videoReactions.nodeId}) in (${sql.join(
        live.map((k) => sql`(${k.lessonId}, ${k.nodeId})`),
        sql`, `,
      )}))`
    : sql`true`;
  const [removed] = await db.select({ n: sql<number>`count(distinct ${s.videoReactions.userId})::int` }).from(s.videoReactions).where(and(scope, outside));
  return {
    scenes: rows.map((r) => ({ lessonId: r.lessonId, nodeId: r.nodeId, sceneHash: r.sceneHash, up: Number(r.up), down: Number(r.down) })),
    reactors: Number(all?.n ?? 0),
    removedReactors: Number(removed?.n ?? 0),
  };
}
