'use client';

import * as React from 'react';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { PRESENTER_CONSENT_TERM } from '@/lib/legal/presenter-consent';
import { Badge } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Checkbox, Field, fieldHintId, Input } from '@/components/ui/input';
import { NewInstructorPanel } from './new-instructor';
import type { LibraryItem } from './library-view';

/**
 * "Apresentador real": uma tela só para guardar as fotos do rosto e a amostra de voz de uma pessoa que autorizou.
 * Fotos por arquivo ou pela câmera, voz gravada no microfone ou por arquivo, o termo e "Salvar". Nada aqui chama
 * fornecedor nem é cobrado: o apresentador fica "aguardando geração" (gerar o avatar e a voz é o passo seguinte).
 * As regras de verdade (tipo, tamanho, duração, aceite) são do servidor; a tela só adianta o aviso.
 */

type Pose = 'front' | 'three_quarter' | 'profile_left' | 'profile_right' | 'up' | 'extra';
type ConsentMode = 'self' | 'on_behalf';

export interface CaptureItem {
  id: string;
  name: string;
  status: 'awaiting_generation' | 'generating' | 'ready' | 'failed';
  photos: Array<{ pose: Pose; url: string }>;
  voiceUrl: string;
  voiceDurationSeconds: number;
  consentName: string;
  consentMode: ConsentMode;
  consentAt: string;
  consentTermVersion: string;
  registeredByName: string | null;
  createdAt: string;
}

const SLOTS: Array<{ pose: Pose; label: string; hint: string }> = [
  { pose: 'front', label: 'De frente', hint: 'olhando para a câmera' },
  { pose: 'three_quarter', label: 'Três quartos', hint: 'rosto um pouco virado' },
  { pose: 'profile_left', label: 'Perfil esquerdo', hint: 'de lado' },
  { pose: 'profile_right', label: 'Perfil direito', hint: 'do outro lado' },
  { pose: 'up', label: 'Rosto para cima', hint: 'queixo levemente erguido' },
  { pose: 'extra', label: 'Extra', hint: 'opcional' },
];
const POSE_LABEL = Object.fromEntries(SLOTS.map((s) => [s.pose, s.label])) as Record<Pose, string>;
const PHOTOS_MIN = 3;
const VOICE_MIN = 10;
const VOICE_MAX = 120;
const PHOTO_MAX_SIDE = 2048;
const STATUS_LABEL: Record<CaptureItem['status'], string> = { awaiting_generation: 'aguardando geração', generating: 'gerando', ready: 'pronto', failed: 'falhou' };
const SAMPLE_TEXT =
  'Oi, tudo bem? Hoje a gente vai conversar sobre como escolher um curso que combine com a sua rotina. Quem trabalha o dia inteiro sabe: tempo é o que mais falta. Por isso vale olhar com calma a carga horária, o formato das aulas e o apoio que você vai ter pelo caminho. Fica comigo que eu te explico tudo, passo a passo, sem pressa.';

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** Seção de instrutores da biblioteca: "Novo instrutor" (fictício, pago) e "Apresentador real" (captura, grátis) lado a lado. */
export function PresenterActions({ templates, captures, withNewInstructor = true }: { templates: LibraryItem[]; captures: CaptureItem[]; withNewInstructor?: boolean }) {
  const [open, setOpen] = React.useState(false);
  const [items, setItems] = React.useState(captures);
  const openButton = !open && (
    <Button variant="secondary" onClick={() => setOpen(true)} data-testid="presenter-capture-open">
      Apresentador real
    </Button>
  );
  return (
    <div className="space-y-4">
      {withNewInstructor ? <NewInstructorPanel templates={templates} actions={openButton} /> : openButton}
      {open && (
        <CaptureForm
          onCancel={() => setOpen(false)}
          onSaved={(c) => {
            setItems((prev) => [c, ...prev]);
            setOpen(false);
          }}
        />
      )}
      {items.length > 0 && (
        <ul className="grid gap-4 lg:grid-cols-2" aria-label="Apresentadores reais" data-testid="presenter-capture-list">
          {items.map((c) => (
            <CaptureCard key={c.id} item={c} onDeleted={() => setItems((prev) => prev.filter((x) => x.id !== c.id))} />
          ))}
        </ul>
      )}
    </div>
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
  const [voice, setVoice] = React.useState<LocalVoice | null>(null);
  const [recording, setRecording] = React.useState<number | null>(null);
  const [consentName, setConsentName] = React.useState('');
  const [mode, setMode] = React.useState<ConsentMode | null>(null);
  const [accepted, setAccepted] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const fileInput = React.useRef<HTMLInputElement>(null);
  const voiceInput = React.useRef<HTMLInputElement>(null);
  const targetPose = React.useRef<Pose | null>(null);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const camStream = React.useRef<MediaStream | null>(null);
  const recorder = React.useRef<{ rec: MediaRecorder; stream: MediaStream; timer: ReturnType<typeof setInterval>; startedAt: number } | null>(null);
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
  const stopCamera = React.useCallback(() => {
    camStream.current?.getTracks().forEach((t) => t.stop());
    camStream.current = null;
    setCamera(null);
  }, []);

  // ao sair da tela: câmera e microfone desligados, prévias liberadas
  React.useEffect(() => {
    const held = urls.current;
    return () => {
      camStream.current?.getTracks().forEach((t) => t.stop());
      if (recorder.current) {
        clearInterval(recorder.current.timer);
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
      setError('Não foi possível abrir a câmera. Libere o acesso no navegador ou envie as fotos por arquivo.');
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

  function removePhoto(pose: Pose) {
    release(photosRef.current[pose]?.url);
    const { [pose]: _gone, ...rest } = photosRef.current;
    setPhotos(rest);
  }

  function setVoiceFile(file: File, seconds: number | null) {
    release(voice?.url);
    setVoice({ file, url: track(file), seconds });
  }

  async function startRecording() {
    setError(null);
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
        setVoiceFile(new File(chunks, `voz-gravada.${mime.includes('mp4') ? 'm4a' : 'webm'}`, { type: mime }), seconds);
        setRecording(null);
      };
      const timer = setInterval(() => {
        const s = (Date.now() - startedAt) / 1000;
        setRecording(s);
        if (s >= VOICE_MAX) stopRecording();
      }, 250);
      recorder.current = { rec, stream, timer, startedAt };
      rec.start();
      setRecording(0);
    } catch {
      setError('Não foi possível usar o microfone. Libere o acesso no navegador ou envie um arquivo de áudio.');
    }
  }
  function stopRecording() {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    clearInterval(r.timer);
    if (r.rec.state !== 'inactive') r.rec.stop();
  }

  const count = Object.keys(photos).length;
  const voiceBad = voice?.seconds != null && (voice.seconds < VOICE_MIN || voice.seconds > VOICE_MAX + 1);
  const missing = [
    name.trim().length < 2 && 'o nome',
    count < PHOTOS_MIN && `${PHOTOS_MIN - count} foto${PHOTOS_MIN - count > 1 ? 's' : ''}`,
    !voice ? 'a voz' : voiceBad && 'uma voz de 10 s a 2 min',
    consentName.trim().length < 5 && 'o nome de quem autoriza',
    !mode && 'quem está registrando',
    !accepted && 'o aceite do termo',
  ].filter(Boolean) as string[];

  async function save() {
    if (missing.length || !voice || !mode) return;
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
    fd.set('voice', voice.file, voice.file.name);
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
    <section className="panel space-y-7 p-5 sm:p-6" aria-labelledby="pc-title" data-testid="presenter-capture-form">
      <div className="space-y-1">
        <h3 id="pc-title" className="font-display text-xl font-semibold">Apresentador real</h3>
        <p className="max-w-prose text-sm text-fg-muted">
          Fotos do rosto e uma amostra de voz de uma pessoa que autorizou. Aqui só guardamos: nada é enviado a fornecedor nem cobrado. Gerar o avatar e a voz é o passo seguinte, com orçamento antes.
        </p>
      </div>

      <div className="max-w-sm">
        <Field label="Nome no vídeo" htmlFor={id('name')} required>
          <Input id={id('name')} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" placeholder="Ex.: Nanda" />
        </Field>
      </div>

      {/* Fotos */}
      <div className="space-y-3" role="group" aria-labelledby="pc-photos-h">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h4 id="pc-photos-h" className="font-medium">Fotos <span className="text-sm font-normal text-fg-muted">({count} de 6, mínimo 3)</span></h4>
            <p className="max-w-prose text-sm text-fg-muted">Só a pessoa no quadro, rosto iluminado e sem nada cobrindo (óculos escuros, boné, máscara, cabelo no rosto).</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => { targetPose.current = null; fileInput.current?.click(); }} data-testid="presenter-capture-upload-photos">
              Enviar fotos
            </Button>
            <Button size="sm" variant="secondary" onClick={() => (camera ? stopCamera() : void openCamera(null))} data-testid="presenter-capture-camera">
              {camera ? 'Fechar câmera' : 'Usar a câmera'}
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

        {camera && (
          <div className="flex flex-col gap-3 rounded-xl border border-line bg-fg/5 p-3 sm:flex-row sm:items-center" data-testid="presenter-capture-camera-box">
            {/* espelhado só na prévia (como um espelho); a foto guardada sai sem espelhar */}
            <video ref={videoRef} muted playsInline className="aspect-[4/3] w-full max-w-xs -scale-x-100 rounded-lg bg-black object-cover" aria-label="Prévia da câmera" />
            <div className="space-y-2">
              <p className="text-sm" aria-live="polite">
                Agora: <strong>{POSE_LABEL[camera]}</strong> <span className="text-fg-muted">({SLOTS.find((s) => s.pose === camera)!.hint})</span>
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void snap()} disabled={snapping} data-testid="presenter-capture-snap">Tirar foto</Button>
                <Button size="sm" variant="ghost" onClick={stopCamera}>Fechar câmera</Button>
              </div>
            </div>
          </div>
        )}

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
      <div className="space-y-3" role="group" aria-labelledby="pc-voice-h">
        <div>
          <h4 id="pc-voice-h" className="font-medium">Voz <span className="text-sm font-normal text-fg-muted">(de 10 s a 2 min)</span></h4>
          <p className="max-w-prose text-sm text-fg-muted">Lugar silencioso, tom de conversa, sem música nem outra pessoa falando.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {recording !== null ? (
            <>
              <Button size="sm" variant="danger" onClick={stopRecording} data-testid="presenter-capture-stop">Parar ({clock(recording)})</Button>
              <p className="text-sm text-fg-muted" aria-live="off">Gravando… {recording < VOICE_MIN ? `faltam ${Math.ceil(VOICE_MIN - recording)} s para o mínimo` : 'pode parar quando quiser (para sozinho em 2:00)'}</p>
            </>
          ) : (
            <>
              <Button size="sm" variant="secondary" onClick={() => void startRecording()} data-testid="presenter-capture-record">{voice ? 'Gravar de novo' : 'Gravar agora'}</Button>
              <Button size="sm" variant="secondary" onClick={() => voiceInput.current?.click()} data-testid="presenter-capture-upload-voice">Enviar áudio</Button>
            </>
          )}
          <input
            ref={voiceInput}
            type="file"
            accept="audio/*,.mp3,.wav,.ogg,.m4a,.webm"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            data-testid="presenter-capture-voice-input"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              setError(null);
              const u = URL.createObjectURL(f);
              void audioSeconds(u).then((seconds) => {
                URL.revokeObjectURL(u);
                setVoiceFile(f, seconds);
              });
            }}
          />
        </div>
        {voice && recording === null && (
          <div className="flex flex-wrap items-center gap-3" data-testid="presenter-capture-voice-ready">
            <audio controls preload="metadata" src={voice.url} className="w-full max-w-sm" aria-label="Amostra de voz" />
            <p className={cn('text-sm', voiceBad ? 'text-danger' : 'text-fg-muted')}>
              {voice.seconds == null ? 'Duração conferida ao salvar.' : voiceBad ? `${clock(voice.seconds)}: precisa ter de 10 s a 2 min.` : `${clock(voice.seconds)} de áudio.`}
            </p>
          </div>
        )}
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">Sugestão de texto para ler (uns 25 segundos)</summary>
          <p className="max-w-prose rounded-lg bg-fg/5 px-3 py-2 text-sm text-fg-muted">{SAMPLE_TEXT}</p>
        </details>
      </div>

      {/* Autorização */}
      <div className="space-y-4 rounded-xl border border-line p-4" role="group" aria-labelledby="pc-consent-h">
        <div>
          <h4 id="pc-consent-h" className="font-medium">{PRESENTER_CONSENT_TERM.title}</h4>
          <p className="text-xs text-fg-faint">Versão {PRESENTER_CONSENT_TERM.version}</p>
        </div>
        <div className="max-h-44 space-y-2 overflow-y-auto rounded-lg bg-fg/5 px-3 py-2 text-sm text-fg-muted" tabIndex={0} role="document" aria-label="Texto do termo de autorização" data-testid="presenter-capture-term">
          {PRESENTER_CONSENT_TERM.paragraphs.map((p) => (
            <p key={p.slice(0, 24)}>{p}</p>
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome completo de quem autoriza" htmlFor={id('consent-name')} hint="A pessoa das fotos e da voz." required>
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
        <h3 className="font-display text-lg font-semibold leading-tight">{item.name}</h3>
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
      <audio controls preload="none" src={item.voiceUrl} className="w-full" aria-label={`Amostra de voz de ${item.name}`} />
      <p className="text-sm text-fg-muted">
        {item.photos.length} fotos · voz de {clock(item.voiceDurationSeconds)} · autorizado por {item.consentName} em {day(item.consentAt)}
        {item.consentMode === 'on_behalf' ? ' (registro feito em nome da pessoa)' : ''}
        {item.registeredByName ? ` · registrado por ${item.registeredByName}` : ''} · termo {item.consentTermVersion}
      </p>
      <div className="space-y-2 border-t border-line pt-4">
        {step === 'confirm' ? (
          <div className="space-y-3" role="group" aria-label="Confirmar exclusão">
            <p className="text-sm">
              Apagar as fotos, a voz e o registro de autorização de <strong>{item.name}</strong>? Não tem volta.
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
          <Button size="sm" variant="ghost" disabled={step === 'busy'} onClick={() => setStep('confirm')} data-testid={`presenter-capture-delete-${item.id}`}>
            {step === 'busy' ? 'Excluindo…' : 'Excluir'}
          </Button>
        )}
        <div aria-live="polite">{error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}</div>
      </div>
    </li>
  );
}
