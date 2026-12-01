'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { PRESENTER_CONSENT_TERM } from '@/lib/legal/presenter-consent';
import { Badge } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox, Field, fieldHintId, Input } from '@/components/ui/input';
import { REAL_PRESENTERS_PATH, realPresenterPath } from './sections';

/**
 * "Apresentador real": criar numa página (`PresenterCaptureCreate`), ver os existentes em outra (`PresenterCaptureList`).
 * O formulário é um painel só, para guardar as fotos do rosto e a voz de uma pessoa que autorizou.
 * Fotos por arquivo ou pela câmera; voz em até três gravações guiadas (microfone ou arquivo), todas no mesmo tom,
 * com texto, jeito de falar e medidor de volume; depois o termo e "Salvar". Nada aqui chama
 * fornecedor nem é cobrado: o apresentador fica "aguardando geração". Gerar o avatar e a voz é outra página
 * (`presenter-generation.tsx`), com orçamento e aprovação.
 * As regras de verdade (tipo, tamanho, duração, aceite) são do servidor; a tela só adianta o aviso.
 */

type Pose = 'front' | 'three_quarter' | 'profile_left' | 'profile_right' | 'up' | 'extra';
type ConsentMode = 'self' | 'on_behalf';
type TakeId = 'opening' | 'explaining' | 'asking';

export interface CaptureItem {
  id: string;
  name: string;
  status: 'awaiting_generation' | 'generating' | 'ready' | 'failed';
  photos: Array<{ pose: Pose; url: string }>;
  voices: Array<{ take: TakeId; url: string; durationSeconds: number }>;
  /** soma das gravações */
  voiceDurationSeconds: number;
  consentName: string;
  consentMode: ConsentMode;
  consentAt: string;
  consentTermVersion: string;
  registeredByName: string | null;
  createdAt: string;
  hasGeneration: boolean;
  simulated: boolean;
}

/** `guide` é a instrução completa mostrada sobre a câmera; `hint` é o resumo do quadrinho vazio. */
const SLOTS: Array<{ pose: Pose; label: string; hint: string; guide: string }> = [
  { pose: 'front', label: 'De frente', hint: 'olhando para a câmera', guide: 'Olhe direto para a câmera. Rosto reto, ombros de frente, expressão neutra e boca fechada.' },
  { pose: 'three_quarter', label: 'Três quartos', hint: 'rosto um pouco virado', guide: 'Vire o rosto um pouco para um lado, sem virar os ombros. Os dois olhos continuam aparecendo.' },
  { pose: 'profile_left', label: 'Perfil esquerdo', hint: 'de lado', guide: 'Vire o rosto todo para a sua esquerda, de lado para a câmera. Aparece um olho só.' },
  { pose: 'profile_right', label: 'Perfil direito', hint: 'do outro lado', guide: 'Agora vire o rosto todo para a sua direita, de lado para a câmera.' },
  { pose: 'up', label: 'Rosto para cima', hint: 'queixo levemente erguido', guide: 'De frente, levante um pouco o queixo, como quem olha para o topo da tela.' },
  { pose: 'extra', label: 'Extra', hint: 'opcional', guide: 'Livre e opcional: de frente com um sorriso leve, por exemplo.' },
];
/** segundos de contagem antes do disparo (dá tempo de virar o rosto: de perfil não dá para olhar o botão) */
const SNAP_DELAY = 3;
const POSE_LABEL = Object.fromEntries(SLOTS.map((s) => [s.pose, s.label])) as Record<Pose, string>;
const PHOTOS_MIN = 3;
/** por gravação: de 10 s a 2 min, até 10 MB; somadas: no máximo 3 min, o ideal é de 1 a 2 min */
const VOICE_MIN = 10;
const VOICE_MAX = 120;
const VOICE_MAX_BYTES = 10 * 1024 * 1024;
const VOICE_TOTAL_MAX = 180;
const VOICE_IDEAL_MIN = 60;
const VOICE_IDEAL_MAX = 120;
/** medidor de volume (dBFS): abaixo disso está baixo; pico acima disso está alto */
const LEVEL_LOW_DB = -35;
const LEVEL_LOUD_PEAK_DB = -3;
const PHOTO_MAX_SIDE = 2048;
const STATUS_LABEL: Record<CaptureItem['status'], string> = { awaiting_generation: 'aguardando geração', generating: 'gerando', ready: 'pronto', failed: 'falhou' };
/**
 * As três gravações da voz, na ordem de envio. A voz clonada copia o ritmo, a energia e a respiração do que ouve,
 * então cada uma diz o que falar e como falar, sempre no mesmo tom (o dos vídeos).
 */
const TAKES: Array<{ id: TakeId; title: string; label: string; how: string; text: string }> = [
  {
    id: 'opening',
    title: '1. Abertura',
    label: 'Abertura',
    how: 'Como quem recebe um aluno que acabou de chegar: sorriso leve, ritmo calmo.',
    text: 'Oi, tudo bem? Que bom ter você aqui. Eu vou te acompanhar neste curso, do começo ao fim. A ideia é simples: conversar com calma sobre o que você precisa saber, sem pressa e sem complicar. Se você trabalha o dia inteiro, eu sei que tempo é o que mais falta. Por isso cada aula é curta e vai direto ao ponto. Pode pausar, voltar e rever quando quiser. Vamos começar?',
  },
  {
    id: 'explaining',
    title: '2. Explicação',
    label: 'Explicação',
    how: 'Como quem explica algo a um colega: claro, com uma pausa curta entre os itens, sem ler correndo.',
    text: 'Antes de escolher um curso, vale olhar três coisas. A primeira é a carga horária: quantas horas por semana você consegue estudar de verdade? A segunda é o formato das aulas, ao vivo ou gravadas. E a terceira é o apoio que você vai ter pelo caminho, como tutoria e material para baixar. Hoje muita gente estuda pelo celular, no ônibus ou no intervalo do trabalho. Então anote: carga horária, formato e apoio.',
  },
  {
    id: 'asking',
    title: '3. Perguntas e fecho',
    label: 'Perguntas e fecho',
    how: 'A mesma voz das outras duas. As perguntas soam como perguntas e a ênfase é natural, sem exagerar.',
    text: 'E aí, ficou alguma dúvida? Se ficou, tudo bem, é assim mesmo que a gente aprende. Volte ao trecho que não ficou claro e ouça de novo, sem culpa. O importante é não parar! Na próxima aula, a gente vê como montar uma rotina de estudo que cabe na sua semana. Você vai ver que é mais fácil do que parece. Valeu por ficar comigo até aqui. Até já!',
  },
];
const TAKE_LABEL = Object.fromEntries(TAKES.map((t) => [t.id, t.label])) as Record<TakeId, string>;
const VOICE_TIPS = [
  'Fale como nos vídeos. A voz clonada copia o ritmo, a energia e até a respiração da gravação: lida sem vida, sai sem vida.',
  'As três gravações no mesmo lugar, à mesma distância do microfone (um palmo) e no mesmo volume e tom. Misturar estilos deixa a voz instável.',
  'Lugar silencioso e sem eco: um quarto com cortina, tapete ou roupas. Evite banheiro, cozinha e sala vazia. Sem música, ventilador, TV ou outra pessoa falando.',
  'Errou? Grave de novo só aquela parte. Evite silêncios longos.',
  'O ideal é somar de 1 a 2 minutos. Uma gravação só já é aceita, mas com menos de 1 minuto a voz tende a sair menos natural.',
];

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** Desenho simples da pose pedida: a cabeça vista pela câmera, com olhos e nariz indicando para onde o rosto aponta. */
function PoseIcon({ pose, className }: { pose: Pose; className?: string }) {
  const face: Record<Pose, { eyes: Array<[number, number]>; nose: string; headX: number }> = {
    front: { eyes: [[40, 44], [60, 44]], nose: 'M50 50 L46 60 L54 60 Z', headX: 50 },
    extra: { eyes: [[40, 44], [60, 44]], nose: 'M50 50 L46 60 L54 60 Z', headX: 50 },
    three_quarter: { eyes: [[47, 44], [64, 44]], nose: 'M60 50 L58 60 L68 59 Z', headX: 50 },
    profile_left: { eyes: [[36, 44]], nose: 'M22 48 L10 58 L23 60 Z', headX: 50 },
    profile_right: { eyes: [[64, 44]], nose: 'M78 48 L90 58 L77 60 Z', headX: 50 },
    up: { eyes: [[40, 36], [60, 36]], nose: 'M50 40 L46 49 L54 49 Z', headX: 50 },
  };
  const f = face[pose];
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx={f.headX} cy="48" rx="28" ry="34" />
      <path d="M22 96 C26 84 38 80 50 80 C62 80 74 84 78 96" />
      {f.eyes.map(([x, y]) => (
        <circle key={`${x}-${y}`} cx={x} cy={y} r="2.5" fill="currentColor" />
      ))}
      <path d={f.nose} fill="currentColor" strokeWidth="2" />
      {pose === 'up' && <path d="M50 20 L50 6 M44 12 L50 6 L56 12" />}
      {pose === 'extra' && <path d="M40 66 Q50 74 60 66" />}
    </svg>
  );
}

/** Página "Novo apresentador real": só o formulário. Ao salvar, vai para a lista. */
export function PresenterCaptureCreate() {
  const router = useRouter();
  return (
    <CaptureForm
      onCancel={() => router.push(REAL_PRESENTERS_PATH)}
      onSaved={() => {
        router.push(REAL_PRESENTERS_PATH);
        router.refresh();
      }}
    />
  );
}

/** Página "Apresentadores reais": os que já foram capturados, com o estado e a exclusão. */
export function PresenterCaptureList({ captures }: { captures: CaptureItem[] }) {
  const [items, setItems] = React.useState(captures);
  React.useEffect(() => setItems(captures), [captures]);
  if (!items.length) {
    return (
      <div className="panel p-8 text-fg-muted" data-testid="presenter-capture-empty">
        <p className="font-medium text-fg">Nenhum apresentador real ainda.</p>
        <p className="mt-2 max-w-prose text-sm">Para criar um, você precisa de 3 a 6 fotos do rosto, de 1 a 3 gravações de voz (o ideal é somar de 1 a 2 min) e a autorização da pessoa.</p>
      </div>
    );
  }
  return (
    <ul className="grid gap-4 lg:grid-cols-2" aria-label="Apresentadores reais" data-testid="presenter-capture-list">
      {items.map((c) => (
        <CaptureCard key={c.id} item={c} onDeleted={() => setItems((prev) => prev.filter((x) => x.id !== c.id))} />
      ))}
    </ul>
  );
}

interface LocalPhoto {
  file: File;
  url: string;
}
interface LocalVoice {
  file: File;
  url: string;
  /** null = o navegador não soube medir; o servidor mede */
  seconds: number | null;
}
type Level = 'low' | 'good' | 'loud';
const LEVEL_TEXT: Record<Level, string> = { low: 'baixo, chegue mais perto', good: 'bom', loud: 'alto, afaste um pouco' };

/** Gravação com algum problema que o servidor vai recusar, ou null. */
function takeProblem(v: LocalVoice): string | null {
  if (v.file.size > VOICE_MAX_BYTES) return 'passa de 10 MB';
  if (v.seconds != null && v.seconds < VOICE_MIN) return `${clock(v.seconds)}: precisa ter pelo menos 10 s`;
  if (v.seconds != null && v.seconds > VOICE_MAX + 1) return `${clock(v.seconds)}: passa de 2 min`;
  return null;
}

/** Desenha a imagem (ou o quadro da câmera) com no máximo 2048 px no lado maior e devolve um JPEG. */
async function encodeJpeg(source: ImageBitmap | HTMLVideoElement, width: number, height: number): Promise<Blob | null> {
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(width, height));
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext('2d')!.drawImage(source, 0, 0, w, h);
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(source, 0, 0, w, h);
  return new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
}

/** Reduz e regrava em JPEG: fica leve e sai sem os metadados da câmera (local, aparelho). */
async function prepareImage(source: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(source, { imageOrientation: 'from-image' });
    const blob = await encodeJpeg(bmp, bmp.width, bmp.height);
    bmp.close();
    if (blob) return new File([blob], (source.name || 'foto').replace(/\.[a-z0-9]+$/i, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    // formato que o navegador não abre: segue o original e o servidor decide
  }
  return source;
}

function audioSeconds(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const a = new Audio();
    const done = (v: number | null) => {
      a.onloadedmetadata = a.onerror = null;
      resolve(v);
    };
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : null);
    a.onerror = () => done(null);
    a.preload = 'metadata';
    a.src = url;
  });
}

/**
 * Medidor de volume ao vivo: a cada 100 ms mede o RMS e o pico do microfone em dBFS. O valor sobe na hora e cai
 * devagar (3 dB por leitura), para a pausa entre frases não piscar "baixo"; o "alto" fica 1 s na tela depois do pico.
 * Sem Web Audio no navegador, devolve null e a gravação segue sem medidor.
 */
function startMeter(stream: MediaStream, onLevel: (l: { db: number; state: Level }) => void): { ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return null;
    const ctx = new Ctx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let shown = -100;
    let loudUntil = 0;
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      let peak = 0;
      for (const x of buf) {
        sum += x * x;
        peak = Math.max(peak, Math.abs(x));
      }
      const rmsDb = 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-5);
      const peakDb = 20 * Math.log10(peak || 1e-5);
      shown = Math.max(rmsDb, shown - 3);
      const now = Date.now();
      if (peakDb > LEVEL_LOUD_PEAK_DB) loudUntil = now + 1000;
      onLevel({ db: shown, state: now < loudUntil ? 'loud' : shown < LEVEL_LOW_DB ? 'low' : 'good' });
    }, 100);
    return { ctx, timer };
  } catch {
    return null;
  }
}
function closeMeter(m: { ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null) {
  if (!m) return;
  clearInterval(m.timer);
  void m.ctx.close().catch(() => undefined);
}

function CaptureForm({ onCancel, onSaved }: { onCancel: () => void; onSaved: (c: CaptureItem) => void }) {
  const [name, setName] = React.useState('');
  const [photos, setPhotosState] = React.useState<Partial<Record<Pose, LocalPhoto>>>({});
  // as fotos passam por etapas assíncronas (reduzir, regravar): quem grava lê sempre o estado mais novo por aqui
  const photosRef = React.useRef<Partial<Record<Pose, LocalPhoto>>>({});
  const setPhotos = (next: Partial<Record<Pose, LocalPhoto>>) => {
    photosRef.current = next;
    setPhotosState(next);
  };
  const [camera, setCamera] = React.useState<Pose | null>(null);
  const [snapping, setSnapping] = React.useState(false);
  /** contagem regressiva do disparo (segundos que faltam), ou null */
  const [countdown, setCountdown] = React.useState<number | null>(null);
  const countdownTimer = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const [takes, setTakesState] = React.useState<Partial<Record<TakeId, LocalVoice>>>({});
  // a gravação termina num callback (onstop): quem grava lê sempre o estado mais novo por aqui
  const takesRef = React.useRef<Partial<Record<TakeId, LocalVoice>>>({});
  const setTakes = (next: Partial<Record<TakeId, LocalVoice>>) => {
    takesRef.current = next;
    setTakesState(next);
  };
  /** gravação em curso: qual, há quantos segundos e até quando pode ir */
  const [recording, setRecording] = React.useState<{ take: TakeId; seconds: number; limit: number } | null>(null);
  const [level, setLevel] = React.useState<{ db: number; state: Level } | null>(null);
  /** aviso para leitor de tela quando uma gravação termina */
  const [voiceStatus, setVoiceStatus] = React.useState('');
  const [meterOff, setMeterOff] = React.useState(false);
  const [consentName, setConsentName] = React.useState('');
  const [mode, setMode] = React.useState<ConsentMode | null>(null);
  const [accepted, setAccepted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const fileInput = React.useRef<HTMLInputElement>(null);
  const voiceInputs = React.useRef<Partial<Record<TakeId, HTMLInputElement | null>>>({});
  const targetPose = React.useRef<Pose | null>(null);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const camStream = React.useRef<MediaStream | null>(null);
  const recorder = React.useRef<{ rec: MediaRecorder; stream: MediaStream; timer: ReturnType<typeof setInterval>; meter: { ctx: AudioContext; timer: ReturnType<typeof setInterval> } | null } | null>(null);
  const urls = React.useRef(new Set<string>());

  const track = (blob: Blob) => {
    const u = URL.createObjectURL(blob);
    urls.current.add(u);
    return u;
  };
  const release = (u?: string) => {
    if (!u) return;
    URL.revokeObjectURL(u);
    urls.current.delete(u);
  };
  const cancelCountdown = React.useCallback(() => {
    if (countdownTimer.current) clearInterval(countdownTimer.current);
    countdownTimer.current = null;
    setCountdown(null);
  }, []);
  const stopCamera = React.useCallback(() => {
    cancelCountdown();
    camStream.current?.getTracks().forEach((t) => t.stop());
    camStream.current = null;
    setCamera(null);
  }, [cancelCountdown]);

  // ao sair da tela: câmera e microfone desligados, prévias liberadas
  React.useEffect(() => {
    const held = urls.current;
    return () => {
      camStream.current?.getTracks().forEach((t) => t.stop());
      if (countdownTimer.current) clearInterval(countdownTimer.current);
      if (recorder.current) {
        clearInterval(recorder.current.timer);
        closeMeter(recorder.current.meter);
        recorder.current.stream.getTracks().forEach((t) => t.stop());
      }
      held.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  const nextEmpty = (from: Partial<Record<Pose, LocalPhoto>>, after?: Pose): Pose | null => {
    const order = SLOTS.map((s) => s.pose);
    const start = after ? order.indexOf(after) + 1 : 0;
    return [...order.slice(start), ...order.slice(0, start)].find((p) => !from[p]) ?? null;
  };

  async function addFiles(files: File[]) {
    setError(null);
    let pose = targetPose.current;
    targetPose.current = null;
    for (const f of files) {
      const slot = pose ?? nextEmpty(photosRef.current);
      pose = null;
      if (!slot) break;
      const file = await prepareImage(f);
      release(photosRef.current[slot]?.url);
      setPhotos({ ...photosRef.current, [slot]: { file, url: track(file) } });
    }
  }

  async function openCamera(pose: Pose | null) {
    setError(null);
    const slot = pose ?? nextEmpty(photosRef.current) ?? 'extra';
    try {
      if (!camStream.current) camStream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false });
      setCamera(slot);
    } catch {
      setError('Não foi possível abrir a câmera. Alguns navegadores embutidos bloqueiam a câmera: abra esta página no Chrome, Safari ou Edge e permita o acesso. Ou envie as fotos por arquivo.');
    }
  }
  // liga o vídeo quando o bloco da câmera aparece
  React.useEffect(() => {
    if (camera && videoRef.current && camStream.current && videoRef.current.srcObject !== camStream.current) {
      videoRef.current.srcObject = camStream.current;
      void videoRef.current.play().catch(() => undefined);
    }
  }, [camera]);

  async function snap() {
    const v = videoRef.current;
    const pose = camera;
    if (!v || !pose || !v.videoWidth || snapping) return;
    setSnapping(true);
    try {
      const blob = await encodeJpeg(v, v.videoWidth, v.videoHeight);
      if (!blob) return;
      const file = new File([blob], `camera-${pose}.jpg`, { type: 'image/jpeg' });
      release(photosRef.current[pose]?.url);
      const next = { ...photosRef.current, [pose]: { file, url: track(file) } };
      setPhotos(next);
      const following = nextEmpty(next, pose);
      if (following) setCamera(following);
      else stopCamera();
    } finally {
      setSnapping(false);
    }
  }

  /** Conta 3, 2, 1 e dispara: a pessoa vira o rosto sem precisar olhar o botão. */
  function snapAfterCountdown() {
    if (countdownTimer.current || snapping) return;
    let left = SNAP_DELAY;
    setCountdown(left);
    countdownTimer.current = setInterval(() => {
      left -= 1;
      if (left > 0) return setCountdown(left);
      cancelCountdown();
      void snap();
    }, 1000);
  }

  function removePhoto(pose: Pose) {
    release(photosRef.current[pose]?.url);
    const { [pose]: _gone, ...rest } = photosRef.current;
    setPhotos(rest);
  }

  function setTakeFile(take: TakeId, file: File, seconds: number | null) {
    release(takesRef.current[take]?.url);
    setTakes({ ...takesRef.current, [take]: { file, url: track(file), seconds } });
  }
  function removeTake(take: TakeId) {
    release(takesRef.current[take]?.url);
    const { [take]: _gone, ...rest } = takesRef.current;
    setTakes(rest);
  }
  /** segundos já usados pelas outras gravações (as que o navegador soube medir) */
  const otherSeconds = (take: TakeId) => TAKES.reduce((sum, t) => (t.id === take ? sum : sum + (takesRef.current[t.id]?.seconds ?? 0)), 0);

  async function startRecording(take: TakeId) {
    if (recorder.current) return;
    setError(null);
    setVoiceStatus('');
    // para sozinha em 2 min ou quando a soma chegaria a 3 min
    const limit = Math.min(VOICE_MAX, VOICE_TOTAL_MAX - otherSeconds(take));
    if (limit < VOICE_MIN) {
      setError('As outras gravações já somam quase 3 min. Remova ou grave de novo uma delas para liberar tempo.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 128_000 } : undefined);
      const chunks: Blob[] = [];
      const startedAt = Date.now();
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = () => {
        const seconds = (Date.now() - startedAt) / 1000;
        stream.getTracks().forEach((t) => t.stop());
        const mime = rec.mimeType || type || 'audio/webm';
        setTakeFile(take, new File(chunks, `voz-${take}.${mime.includes('mp4') ? 'm4a' : 'webm'}`, { type: mime }), seconds);
        setRecording(null);
        setLevel(null);
        setVoiceStatus(`Gravação ${TAKE_LABEL[take]} pronta: ${clock(seconds)}.`);
      };
      const timer = setInterval(() => {
        const s = (Date.now() - startedAt) / 1000;
        setRecording({ take, seconds: s, limit });
        if (s >= limit) stopRecording();
      }, 250);
      const meter = startMeter(stream, setLevel);
      setMeterOff(!meter);
      recorder.current = { rec, stream, timer, meter };
      rec.start();
      setRecording({ take, seconds: 0, limit });
    } catch {
      setError('Não foi possível usar o microfone. Alguns navegadores embutidos bloqueiam o microfone: abra esta página no Chrome, Safari ou Edge e permita o acesso. Ou envie um arquivo de áudio.');
    }
  }
  function stopRecording() {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    clearInterval(r.timer);
    closeMeter(r.meter);
    if (r.rec.state !== 'inactive') r.rec.stop();
  }

  function addVoiceFile(take: TakeId, f: File) {
    setError(null);
    if (f.size > VOICE_MAX_BYTES) {
      setError(`O áudio de ${TAKE_LABEL[take]} passa de 10 MB. Envie um arquivo menor ou grave pelo microfone.`);
      return;
    }
    const u = URL.createObjectURL(f);
    void audioSeconds(u).then((seconds) => {
      URL.revokeObjectURL(u);
      setTakeFile(take, f, seconds);
    });
  }

  const count = Object.keys(photos).length;
  const filledTakes = TAKES.filter((t) => takes[t.id]);
  const badTakes = filledTakes.filter((t) => takeProblem(takes[t.id]!));
  const voiceTotal = filledTakes.reduce((sum, t) => sum + (takes[t.id]!.seconds ?? 0), 0);
  const voiceTotalUnknown = filledTakes.some((t) => takes[t.id]!.seconds == null);
  const voiceTooLong = voiceTotal > VOICE_TOTAL_MAX + 1;
  const missing = [
    name.trim().length < 2 && 'o nome',
    count < PHOTOS_MIN && `${PHOTOS_MIN - count} foto${PHOTOS_MIN - count > 1 ? 's' : ''}`,
    !filledTakes.length && 'pelo menos uma gravação de voz',
    badTakes.length > 0 && `corrigir a gravação ${badTakes.map((t) => TAKE_LABEL[t.id]).join(' e ')} (de 10 s a 2 min, até 10 MB)`,
    voiceTooLong && 'a voz com no máximo 3 min somados',
    (consentName.trim().length < 5 || !/\S\s+\S/.test(consentName.trim())) && 'o nome completo de quem autoriza (nome e sobrenome)',
    !mode && 'quem está registrando',
    !accepted && 'o aceite do termo',
  ].filter(Boolean) as string[];

  async function save() {
    if (missing.length || !filledTakes.length || !mode) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.set('name', name.trim());
    for (const s of SLOTS) {
      const p = photos[s.pose];
      if (!p) continue;
      fd.append('photo', p.file, p.file.name);
      fd.append('pose', s.pose);
    }
    // contrato com o servidor: um par voice/voiceTake por gravação, na ordem de TAKES
    for (const t of filledTakes) {
      const v = takes[t.id]!;
      fd.append('voice', v.file, v.file.name);
      fd.append('voiceTake', t.id);
    }
    fd.set('consentName', consentName.trim());
    fd.set('consentMode', mode);
    fd.set('consentAccepted', 'true');
    fd.set('termVersion', PRESENTER_CONSENT_TERM.version);
    try {
      const r = await api<{ capture: CaptureItem }>('/api/library/presenter-captures', { method: 'POST', body: fd });
      stopCamera();
      onSaved(r.capture);
    } catch (e) {
      setError(errText(e, 'Não foi possível salvar. Tente de novo.'));
      setBusy(false);
    }
  }

  const id = (s: string) => `pc-${s}`;
  return (
    <section className="panel space-y-7 p-5 sm:p-6" aria-label="Novo apresentador real" data-testid="presenter-capture-form">
      <div className="max-w-sm">
        <Field label="Nome no vídeo" htmlFor={id('name')} required>
          <Input id={id('name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" placeholder="Ex.: Nanda" />
        </Field>
      </div>

      {/* Fotos */}
      <div className="space-y-3" role="group" aria-labelledby="pc-photos-h">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="pc-photos-h" className="font-display text-lg font-semibold">Fotos <span className="text-sm font-normal text-fg-muted">({count} de 6, mínimo 3)</span></h2>
            <p className="max-w-prose text-sm text-fg-muted">Só a pessoa no quadro, rosto iluminado e sem nada cobrindo (óculos escuros, boné, máscara, cabelo no rosto). Pela câmera, a tela diz qual pose fazer em cada foto.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => { targetPose.current = null; fileInput.current?.click(); }} data-testid="presenter-capture-upload-photos">
              Enviar fotos
            </Button>
            <Button size="sm" variant="secondary" onClick={() => (camera ? stopCamera() : void openCamera(null))} data-testid="presenter-capture-camera">
              {camera ? 'Fechar câmera' : 'Tirar com a câmera (guiado)'}
            </Button>
          </div>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="presenter-capture-photo-input"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (files.length) void addFiles(files);
          }}
        />

        {camera && (() => {
          const slot = SLOTS.find((x) => x.pose === camera)!;
          const index = SLOTS.findIndex((x) => x.pose === camera);
          return (
            <div className="grid gap-4 rounded-xl border border-line bg-fg/5 p-3 sm:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] sm:p-4" data-testid="presenter-capture-camera-box">
              <div className="relative overflow-hidden rounded-lg bg-black">
                {/* espelhado só na prévia (como um espelho); a foto guardada sai sem espelhar */}
                <video ref={videoRef} muted playsInline className="aspect-[4/3] w-full -scale-x-100 object-cover" aria-label="Prévia da câmera" />
                {/* guia de enquadramento: o rosto dentro do oval */}
                <svg viewBox="0 0 400 300" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
                  <ellipse cx="200" cy="140" rx="78" ry="104" fill="none" stroke="white" strokeOpacity="0.85" strokeWidth="2.5" strokeDasharray="10 8" />
                </svg>
                <p className="pointer-events-none absolute inset-x-0 top-0 bg-black/60 px-3 py-2 text-sm font-medium text-white">
                  Foto {index + 1} de {SLOTS.length}: {slot.label}
                </p>
                {countdown !== null && (
                  <p className="pointer-events-none absolute inset-0 grid place-items-center text-8xl font-bold text-white [text-shadow:0_2px_12px_rgb(0_0_0/0.8)]" aria-hidden="true" data-testid="presenter-capture-countdown">
                    {countdown}
                  </p>
                )}
              </div>
              <div className="space-y-4">
                <div className="flex items-start gap-3" aria-live="polite">
                  <PoseIcon pose={camera} className="h-20 w-20 shrink-0 text-accent" />
                  <div className="space-y-1">
                    <p className="font-display text-lg font-semibold leading-tight" data-testid="presenter-capture-pose-title">{slot.label}</p>
                    <p className="text-sm" data-testid="presenter-capture-pose-guide">{slot.guide}</p>
                    <p className="text-xs text-fg-muted">Rosto dentro do oval, bem iluminado, só você no quadro.</p>
                  </div>
                </div>
                <p className="sr-only" role="status">{countdown !== null ? `Foto em ${countdown}` : ''}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" onClick={snapAfterCountdown} disabled={snapping || countdown !== null} data-testid="presenter-capture-snap-timer">
                    {countdown !== null ? `Foto em ${countdown}…` : `Tirar foto em ${SNAP_DELAY} s`}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => { cancelCountdown(); void snap(); }} disabled={snapping} data-testid="presenter-capture-snap">Tirar agora</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      cancelCountdown();
                      const following = SLOTS[(index + 1) % SLOTS.length]!.pose;
                      setCamera(following);
                    }}
                  >
                    Pular esta pose
                  </Button>
                  <Button size="sm" variant="ghost" onClick={stopCamera}>Fechar câmera</Button>
                </div>
                <ol className="flex flex-wrap gap-1.5 text-xs" aria-label="Poses">
                  {SLOTS.map((x) => (
                    <li key={x.pose}>
                      <button
                        type="button"
                        onClick={() => { cancelCountdown(); setCamera(x.pose); }}
                        aria-current={x.pose === camera ? 'step' : undefined}
                        className={cn('min-h-11 rounded-full border px-3', x.pose === camera ? 'border-accent bg-accent/10 font-medium text-fg' : photos[x.pose] ? 'border-success/50 text-success' : 'border-line text-fg-muted hover:bg-fg/5')}
                      >
                        {photos[x.pose] ? '✓ ' : ''}{x.label}
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          );
        })()}

        <ul className="grid grid-cols-3 gap-3 sm:grid-cols-6">
          {SLOTS.map((s) => {
            const p = photos[s.pose];
            return (
              <li key={s.pose} className="space-y-1.5">
                <div className={cn('relative aspect-[3/4] overflow-hidden rounded-xl border', p ? 'border-line' : 'border-dashed border-line-strong', camera === s.pose && 'ring-2 ring-accent')}>
                  <button
                    type="button"
                    className="grid h-full w-full place-items-center text-center text-xs text-fg-muted hover:bg-fg/5"
                    aria-label={p ? `Trocar a foto: ${s.label}` : `Enviar a foto: ${s.label}`}
                    onClick={() => {
                      if (camera) return setCamera(s.pose);
                      targetPose.current = s.pose;
                      fileInput.current?.click();
                    }}
                    data-testid={`presenter-capture-slot-${s.pose}`}
                  >
                    {p ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.url} alt={`Foto: ${s.label}`} className="h-full w-full object-cover" />
                    ) : (
                      <span className="px-1">
                        <span aria-hidden="true" className="block text-xl leading-none">+</span>
                        {s.hint}
                      </span>
                    )}
                  </button>
                  {p && (
                    <button type="button" onClick={() => removePhoto(s.pose)} aria-label={`Remover a foto: ${s.label}`} className="absolute right-1 top-1 grid h-11 w-11 place-items-center rounded-full bg-black/60 text-lg text-white hover:bg-black/80">
                      <span aria-hidden="true">×</span>
                    </button>
                  )}
                </div>
                <p className="text-center text-xs font-medium">{s.label}</p>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Voz */}
      <div className="space-y-4" role="group" aria-labelledby="pc-voice-h">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="pc-voice-h" className="font-display text-lg font-semibold">Voz <span className="text-sm font-normal text-fg-muted">(até 3 gravações, no mínimo 1)</span></h2>
            <p className="max-w-prose text-sm text-fg-muted">Cada gravação tem um texto para ler e o jeito de falar. Grave as três no mesmo tom, o que você usa nos vídeos.</p>
          </div>
          <p className={cn('text-sm', voiceTooLong ? 'font-medium text-danger' : 'text-fg-muted')} data-testid="presenter-capture-voice-total">
            Total: <strong className="font-semibold text-fg">{clock(voiceTotal)}</strong>
            {voiceTotalUnknown ? ' (mais o que é conferido ao salvar)' : ''} · ideal de {clock(VOICE_IDEAL_MIN)} a {clock(VOICE_IDEAL_MAX)}
          </p>
        </div>

        <div className="max-w-prose rounded-xl border border-line bg-fg/5 p-4" data-testid="presenter-capture-voice-tips">
          <h3 className="text-sm font-semibold">Para a voz sair natural</h3>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-fg-muted">
            {VOICE_TIPS.map((tip) => (
              <li key={tip.slice(0, 24)}>{tip}</li>
            ))}
          </ul>
        </div>

        <ol className="space-y-3" aria-label="Gravações de voz">
          {TAKES.map((t) => {
            const v = takes[t.id];
            const active = recording?.take === t.id;
            const busyElsewhere = recording !== null && !active;
            const problem = v ? takeProblem(v) : null;
            return (
              <li key={t.id} className={cn('rounded-xl border p-4', active ? 'border-danger/50 bg-danger-soft' : v && !problem ? 'border-success/50' : 'border-line')} data-testid={`presenter-capture-take-${t.id}`}>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-display font-semibold">
                    {t.title}
                    {v && !problem && !active && <span className="ml-2 text-sm font-normal text-success">✓ gravada</span>}
                  </h3>
                  {active && <p className="text-xs font-medium uppercase tracking-wide text-danger">Gravando: leia em voz alta</p>}
                </div>
                <p className="mt-1 text-sm"><span className="font-medium">Como falar:</span> <span className="text-fg-muted">{t.how}</span></p>
                <p className={cn('mt-3 max-w-prose text-fg', active ? 'text-lg leading-relaxed' : 'rounded-lg bg-fg/5 px-3 py-2 text-sm')}>{t.text}</p>

                {active && recording && (
                  <div className="mt-4 space-y-3">
                    <div className="space-y-1">
                      <div className="h-2 overflow-hidden rounded-full bg-fg/10" role="progressbar" aria-label="Tempo de gravação" aria-valuemin={0} aria-valuemax={Math.floor(recording.limit)} aria-valuenow={Math.floor(recording.seconds)}>
                        <div className={cn('h-full rounded-full', recording.seconds < VOICE_MIN ? 'bg-paid' : 'bg-success')} style={{ width: `${Math.min(100, (recording.seconds / (recording.seconds < VOICE_MIN ? VOICE_MIN : recording.limit)) * 100)}%` }} />
                      </div>
                      <p className="text-xs text-fg-muted">
                        {recording.seconds < VOICE_MIN
                          ? `Mínimo de ${VOICE_MIN} s: faltam ${Math.ceil(VOICE_MIN - recording.seconds)} s.`
                          : `${clock(recording.seconds)} de ${clock(recording.limit)}. Termine o texto e pare (para sozinha em ${clock(recording.limit)}).`}
                      </p>
                    </div>
                    {/* sem aria-live de propósito: o leitor de tela falando seria gravado junto */}
                    <div className="flex items-center gap-3" data-testid="presenter-capture-level">
                      <span className="text-xs font-medium">Volume</span>
                      <div className="h-2 w-32 overflow-hidden rounded-full bg-fg/10" aria-hidden="true">
                        <div
                          className={cn('h-full rounded-full transition-[width] duration-100', !level ? 'bg-fg/20' : level.state === 'good' ? 'bg-success' : level.state === 'low' ? 'bg-paid' : 'bg-danger')}
                          style={{ width: `${level ? Math.max(0, Math.min(100, ((level.db + 60) / 60) * 100)) : 0}%` }}
                        />
                      </div>
                      <span className={cn('text-sm', level?.state === 'good' ? 'text-success' : level ? 'font-medium text-fg' : 'text-fg-muted')}>
                        {level ? LEVEL_TEXT[level.state] : meterOff ? 'medidor indisponível neste navegador' : 'medindo…'}
                      </span>
                    </div>
                    <Button size="sm" variant="danger" onClick={stopRecording} data-testid="presenter-capture-stop">Parar ({clock(recording.seconds)})</Button>
                  </div>
                )}

                {!active && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={() => void startRecording(t.id)} disabled={busyElsewhere || busy} aria-label={`${v ? 'Gravar de novo' : 'Gravar agora'}: ${t.label}`} data-testid={`presenter-capture-record-${t.id}`}>
                      {v ? 'Gravar de novo' : 'Gravar agora'}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => voiceInputs.current[t.id]?.click()} disabled={busyElsewhere || busy} aria-label={`Enviar áudio: ${t.label}`} data-testid={`presenter-capture-upload-voice-${t.id}`}>
                      Enviar áudio
                    </Button>
                    {v && (
                      <Button size="sm" variant="ghost" onClick={() => removeTake(t.id)} disabled={busyElsewhere || busy} aria-label={`Remover a gravação: ${t.label}`}>
                        Remover
                      </Button>
                    )}
                  </div>
                )}
                <input
                  ref={(el) => {
                    voiceInputs.current[t.id] = el;
                  }}
                  type="file"
                  accept="audio/*,.mp3,.wav,.ogg,.m4a,.webm"
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  data-testid={`presenter-capture-voice-input-${t.id}`}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) addVoiceFile(t.id, f);
                  }}
                />
                {v && !active && (
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <audio controls preload="metadata" src={v.url} className="w-full max-w-sm" aria-label={`Gravação: ${t.label}`} />
                    <p className={cn('text-sm', problem ? 'text-danger' : 'text-fg-muted')}>
                      {problem ? `${problem}. Grave de novo ou envie outro arquivo.` : v.seconds == null ? 'Duração conferida ao salvar.' : `${clock(v.seconds)} de áudio.`}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        <div aria-live="polite" className="space-y-2">
          <p className="sr-only" role="status">{voiceStatus}</p>
          {filledTakes.length > 0 && !voiceTooLong && !voiceTotalUnknown && voiceTotal < VOICE_IDEAL_MIN && recording === null && (
            <p className="max-w-prose rounded-lg bg-paid-soft px-3 py-2 text-sm" data-testid="presenter-capture-voice-short">
              A voz soma {clock(voiceTotal)}. Já dá para salvar, mas com menos de 1 minuto ela tende a sair menos natural: grave mais uma das partes.
            </p>
          )}
          {voiceTooLong && (
            <p className="max-w-prose rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="presenter-capture-voice-long">
              A voz soma {clock(voiceTotal)} e o máximo é 3:00 (mais que isso não melhora o resultado). Remova ou grave de novo uma das partes, mais curta.
            </p>
          )}
        </div>
      </div>

      {/* Autorização */}
      <div className="space-y-4 rounded-xl border border-line p-4" role="group" aria-labelledby="pc-consent-h">
        <div>
          <h2 id="pc-consent-h" className="font-display text-lg font-semibold">{PRESENTER_CONSENT_TERM.title}</h2>
          <p className="text-xs text-fg-faint">Versão {PRESENTER_CONSENT_TERM.version}</p>
        </div>
        <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg bg-fg/5 px-3 py-2 text-sm text-fg-muted" tabIndex={0} role="document" aria-label="Texto do termo de autorização" data-testid="presenter-capture-term">
          {PRESENTER_CONSENT_TERM.paragraphs.map((p) => (
            <p key={p.slice(0, 24)}>{p}</p>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome completo de quem autoriza" htmlFor={id('consent-name')} hint="Nome e sobrenome da pessoa das fotos e da voz, não de quem está registrando." required>
            <Input id={id('consent-name')} value={consentName} onChange={(e) => setConsentName(e.target.value)} maxLength={120} autoComplete="off" aria-describedby={fieldHintId(id('consent-name'))} />
          </Field>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Quem está registrando <span className="ml-2 text-xs font-medium text-fg-muted">(obrigatório)</span></legend>
            {([['self', 'Sou a própria pessoa'], ['on_behalf', 'Registro em nome dela, com autorização']] as const).map(([v, label]) => (
              <label key={v} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
                <input type="radio" name="pc-consent-mode" value={v} checked={mode === v} onChange={() => setMode(v)} className="h-5 w-5 shrink-0 accent-accent" data-testid={`presenter-capture-mode-${v}`} />
                {label}
              </label>
            ))}
          </fieldset>
        </div>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
          <Checkbox checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="mt-0.5" data-testid="presenter-capture-accept" />
          <span>Li o termo e autorizo o uso do rosto e da voz como descrito. Sem este aceite, nada é salvo.</span>
        </label>
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void save()} disabled={busy || missing.length > 0 || recording !== null} data-testid="presenter-capture-save">
            {busy ? 'Salvando…' : 'Salvar apresentador'}
          </Button>
          <Button variant="ghost" onClick={onCancel} disabled={busy}>Cancelar</Button>
          {missing.length > 0 && <p className="text-sm text-fg-muted" data-testid="presenter-capture-missing">Falta: {missing.join(', ')}.</p>}
        </div>
        <div aria-live="polite">{error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="presenter-capture-error">{error}</p>}</div>
      </div>
    </section>
  );
}

function CaptureCard({ item, onDeleted }: { item: CaptureItem; onDeleted: () => void }) {
  const [step, setStep] = React.useState<'idle' | 'confirm' | 'busy'>('idle');
  const [error, setError] = React.useState<string | null>(null);
  return (
    <li className="panel space-y-4 p-5" data-testid={`presenter-capture-${item.id}`}>
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-lg font-semibold leading-tight">{item.name}</h2>
        <Badge tone={item.status === 'ready' ? 'success' : item.status === 'failed' ? 'danger' : 'warning'}>{STATUS_LABEL[item.status]}</Badge>
        <span className="text-xs text-fg-faint">pessoa real</span>
      </header>
      <ul className="grid grid-cols-6 gap-1.5">
        {item.photos.map((p) => (
          <li key={p.url}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={`${item.name}: ${POSE_LABEL[p.pose].toLowerCase()}`} className="aspect-[3/4] w-full rounded-lg border border-line object-cover" loading="lazy" />
          </li>
        ))}
      </ul>
      <ul className="space-y-2" aria-label={`Gravações de voz de ${item.name}`}>
        {item.voices.map((v) => (
          <li key={v.url} className="space-y-1">
            <p className="text-xs font-medium text-fg-muted">{TAKE_LABEL[v.take] ?? v.take} · {clock(v.durationSeconds)}</p>
            <audio controls preload="none" src={v.url} className="w-full" aria-label={`${TAKE_LABEL[v.take] ?? v.take}: voz de ${item.name}`} />
          </li>
        ))}
      </ul>
      <p className="text-sm text-fg-muted">
        {item.photos.length} fotos · voz de {clock(item.voiceDurationSeconds)} em {item.voices.length} {item.voices.length === 1 ? 'gravação' : 'gravações'} · autorizado por {item.consentName} em {day(item.consentAt)}
        {item.consentMode === 'on_behalf' ? ' (registro feito em nome da pessoa)' : ''}
        {item.registeredByName ? ` · registrado por ${item.registeredByName}` : ''} · termo {item.consentTermVersion}
      </p>
      <div className="space-y-2 border-t border-line pt-4">
        {step === 'confirm' ? (
          <div className="space-y-3" role="group" aria-label="Confirmar exclusão">
            <p className="text-sm">
              Apagar as fotos, a voz e o registro de autorização de <strong>{item.name}</strong>?
              {item.hasGeneration && (item.simulated ? ' O avatar e a voz de demonstração e o kit na biblioteca saem junto.' : ' O avatar no HeyGen, a voz clonada no ElevenLabs e o kit na biblioteca são apagados primeiro.')} Não tem volta.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="danger"
                onClick={async () => {
                  setStep('busy');
                  setError(null);
                  try {
                    await api(`/api/library/presenter-captures/${item.id}`, { method: 'DELETE' });
                    onDeleted();
                  } catch (e) {
                    setError(errText(e, 'Não foi possível excluir. Tente de novo.'));
                    setStep('idle');
                  }
                }}
                data-testid={`presenter-capture-delete-confirm-${item.id}`}
              >
                Sim, apagar tudo
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setStep('idle')}>Cancelar</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Link href={realPresenterPath(item.id)} className={cn(buttonVariants({ size: 'sm', variant: item.status === 'awaiting_generation' ? 'primary' : 'secondary' }))} data-testid={`presenter-capture-generate-${item.id}`}>
              {item.status === 'awaiting_generation' ? 'Gerar avatar e voz' : item.status === 'ready' ? 'Ver avatar e voz' : 'Ver a geração'}
            </Link>
            <Button size="sm" variant="ghost" disabled={step === 'busy'} onClick={() => setStep('confirm')} data-testid={`presenter-capture-delete-${item.id}`}>
              {step === 'busy' ? 'Excluindo…' : 'Excluir'}
            </Button>
          </div>
        )}
        <div aria-live="polite">{error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}</div>
      </div>
    </li>
  );
}
