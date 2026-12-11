import { ApiError } from '@lemonfizz/client';
import {
  type AttachmentDto,
  fileSizeLabel,
  isViewableImage,
  MAX_ATTACHMENTS_PER_MESSAGE,
  UPLOAD_ACCEPT,
} from '@lemonfizz/shared';
import { Download, FileText, Film, LoaderCircle, Paperclip, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api';
import { Button } from './ui';

/** Files in a sent message: pictures and videos shown, other files as download cards. */
export function MessageAttachments({ attachments }: { attachments: AttachmentDto[] }) {
  if (attachments.length === 0) return null;
  const media = attachments.filter((a) => isViewableImage(a) || a.kind === 'video');
  const files = attachments.filter((a) => !media.includes(a));
  return (
    <div className="msg-files">
      {media.length ? (
        <div className={media.length > 1 ? 'msg-media grid' : 'msg-media'}>
          {media.map((a) =>
            a.kind === 'video' ? (
              // biome-ignore lint/a11y/useMediaCaption: people's own clips have no captions to offer
              <video
                key={a.id}
                controls
                preload="metadata"
                src={api.files.url(a.url)}
                aria-label={a.fileName}
              />
            ) : (
              <a key={a.id} href={api.files.url(a.url)} target="_blank" rel="noopener noreferrer">
                <img
                  src={api.files.url(a.url)}
                  alt={a.fileName}
                  loading="lazy"
                  width={a.width ?? undefined}
                  height={a.height ?? undefined}
                />
              </a>
            ),
          )}
        </div>
      ) : null}
      {files.map((a) => (
        <a key={a.id} className="file-card" href={api.files.url(a.url)} download={a.fileName}>
          <FileText aria-hidden="true" />
          <span className="grow">
            <span className="name">{a.fileName}</span>
            <span className="meta">
              {a.kind === 'pdf' ? 'PDF' : 'File'} · {fileSizeLabel(a.size)}
            </span>
          </span>
          <Download aria-hidden="true" />
          <span className="visually-hidden">Download</span>
        </a>
      ))}
    </div>
  );
}

export interface PendingFile {
  key: string;
  name: string;
  /** A local preview for pictures. */
  preview: string | null;
  status: 'uploading' | 'ready' | 'failed';
  attachment?: AttachmentDto;
  error?: string;
}

async function imageSize(file: File): Promise<{ width: number; height: number } | null> {
  if (!file.type.startsWith('image/') || typeof createImageBitmap === 'undefined') return null;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

/** Files added to the message being written: each uploads as soon as it's added. */
export function usePendingFiles() {
  const [files, setFiles] = useState<PendingFile[]>([]);
  const filesRef = useRef(files);
  filesRef.current = files;

  // Let go of previews when the conversation closes.
  useEffect(
    () => () => {
      for (const f of filesRef.current) if (f.preview) URL.revokeObjectURL(f.preview);
    },
    [],
  );

  const add = useCallback((picked: FileList | File[]) => {
    const update = (key: string, patch: Partial<PendingFile>) =>
      setFiles((list) => list.map((f) => (f.key === key ? { ...f, ...patch } : f)));
    const room = MAX_ATTACHMENTS_PER_MESSAGE - filesRef.current.length;
    const chosen = Array.from(picked).slice(0, Math.max(0, room));
    const added = chosen.map((file) => ({
      file,
      pending: {
        key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name || 'Pasted picture',
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
        status: 'uploading' as const,
      },
    }));
    setFiles((list) => [...list, ...added.map((a) => a.pending)]);
    for (const { file, pending } of added) {
      void (async () => {
        try {
          const form = new FormData();
          const size = await imageSize(file);
          if (size) {
            form.append('width', String(size.width));
            form.append('height', String(size.height));
          }
          form.append('file', file, file.name || 'picture.png');
          const attachment = await api.files.upload(form);
          update(pending.key, { status: 'ready', attachment });
        } catch (err) {
          update(pending.key, {
            status: 'failed',
            error: err instanceof ApiError ? err.message : "Couldn't upload. Check your connection.",
          });
        }
      })();
    }
    return picked.length - chosen.length;
  }, []);

  const remove = useCallback((key: string) => {
    const f = filesRef.current.find((x) => x.key === key);
    if (!f) return;
    if (f.preview) URL.revokeObjectURL(f.preview);
    // Unsent uploads are taken back now; files already saved go when the edit is saved.
    if (f.attachment) void api.files.remove(f.attachment.id).catch(() => undefined);
    setFiles((list) => list.filter((x) => x.key !== key));
  }, []);

  /** Takes the uploaded files for sending and empties the tray. */
  const take = useCallback((): AttachmentDto[] => {
    const ready = filesRef.current.flatMap((f) => (f.attachment ? [f.attachment] : []));
    for (const f of filesRef.current) if (f.preview) URL.revokeObjectURL(f.preview);
    setFiles([]);
    return ready;
  }, []);

  /** Puts files back after a message failed to send. */
  const restore = useCallback((attachments: AttachmentDto[]) => {
    setFiles((list) => [
      ...attachments.map((a) => ({
        key: a.id,
        name: a.fileName,
        preview: null,
        status: 'ready' as const,
        attachment: a,
      })),
      ...list,
    ]);
  }, []);

  /** Starts over with these files (an announcement or article being edited), or none. */
  const reset = useCallback((attachments: AttachmentDto[] = []) => {
    for (const f of filesRef.current) if (f.preview) URL.revokeObjectURL(f.preview);
    setFiles(
      attachments.map((a) => ({
        key: a.id,
        name: a.fileName,
        preview: null,
        status: 'ready' as const,
        attachment: a,
      })),
    );
  }, []);

  return {
    files,
    add,
    remove,
    take,
    restore,
    reset,
    /** The uploaded files, in order, for saving. */
    readyIds: files.flatMap((f) => (f.attachment ? [f.attachment.id] : [])),
    uploading: files.some((f) => f.status === 'uploading'),
    failed: files.some((f) => f.status === 'failed'),
    ready: files.filter((f) => f.status === 'ready').length,
    full: files.length >= MAX_ATTACHMENTS_PER_MESSAGE,
  };
}

/** The tray of files above the message box. */
export function PendingTray({ files, onRemove }: { files: PendingFile[]; onRemove: (key: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul className="pending-files" aria-label="Files to send">
      {files.map((f) => (
        <li key={f.key} className={`pending-file ${f.status}`}>
          {f.preview && f.status !== 'failed' ? (
            <img src={f.preview} alt="" />
          ) : f.attachment?.kind === 'video' ? (
            <Film aria-hidden="true" />
          ) : (
            <FileText aria-hidden="true" />
          )}
          <span className="grow">
            <span className="name">{f.name}</span>
            <span className="meta" role={f.status === 'failed' ? 'alert' : undefined}>
              {f.status === 'uploading' ? (
                <>
                  <LoaderCircle className="spin" aria-hidden="true" /> Uploading…
                </>
              ) : f.status === 'failed' ? (
                <>
                  <TriangleAlert aria-hidden="true" /> {f.error}
                </>
              ) : f.attachment ? (
                fileSizeLabel(f.attachment.size)
              ) : null}
            </span>
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label={`Remove ${f.name}`}
            onClick={() => onRemove(f.key)}
          >
            <X />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Pictures and documents for an announcement or article: pick, see them upload, take them off. */
export function AttachmentField({
  tray,
  limit,
  hint = 'Photos, videos, PDFs and Office documents.',
  label = 'Pictures and files',
  addLabel = 'Add pictures or files',
}: {
  tray: ReturnType<typeof usePendingFiles>;
  limit: number;
  hint?: string;
  label?: string;
  addLabel?: string;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="field">
      <span id={`${id}-label`} className="label">
        {label} <span className="muted">(optional)</span>
      </span>
      <PendingTray files={tray.files} onRemove={tray.remove} />
      <div className="row wrap" style={{ alignItems: 'center' }}>
        <Button
          size="sm"
          icon={<Paperclip />}
          aria-describedby={`${id}-hint`}
          disabled={tray.files.length >= limit}
          onClick={() => input.current?.click()}
        >
          {addLabel}
        </Button>
        <span id={`${id}-hint`} className="hint">
          {hint} Up to {limit}.
        </span>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        accept={UPLOAD_ACCEPT}
        hidden
        aria-labelledby={`${id}-label`}
        onChange={(e) => {
          if (e.target.files)
            tray.add(Array.from(e.target.files).slice(0, Math.max(0, limit - tray.files.length)));
          e.target.value = '';
        }}
      />
    </div>
  );
}
