/** Files shared in chats (and later announcements, articles and forms). */

export const ATTACHMENT_KINDS = ['image', 'video', 'pdf', 'file'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

export interface AttachmentDto {
  id: string;
  fileName: string;
  /** Worked out from the file itself, not from its name. */
  contentType: string;
  size: number;
  kind: AttachmentKind;
  /** Images only, when the app that sent it said. Used to keep the layout steady while it loads. */
  width: number | null;
  height: number | null;
  /** Path on the API that serves the file for a few hours, without a sign-in token. */
  url: string;
}

export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
/** The API can be set lower or higher (UPLOAD_MAX_MB); this is the default. */
export const DEFAULT_UPLOAD_MAX_MB = 25;

/** What the file pickers offer. The API checks the file's contents whatever the picker allowed. */
export const UPLOAD_ACCEPT = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/heic',
  'image/heif',
  'video/mp4',
  'video/quicktime',
  'application/pdf',
  '.docx',
  '.xlsx',
  '.pptx',
  '.txt',
  '.csv',
].join(',');

export function attachmentKind(contentType: string): AttachmentKind {
  if (contentType === 'application/pdf') return 'pdf';
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  return 'file';
}

/** Images a browser can show inline. HEIC shows on Apple devices only, so it's offered as a download elsewhere. */
export function isViewableImage(a: Pick<AttachmentDto, 'kind' | 'contentType'>): boolean {
  return a.kind === 'image' && a.contentType !== 'image/heic';
}

export function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** A short line for chat previews and notifications, e.g. "Photo", "3 photos", "roster.pdf". */
export function attachmentSummary(attachments: Pick<AttachmentDto, 'kind' | 'fileName'>[]): string {
  if (attachments.length === 0) return '';
  const first = attachments[0];
  if (attachments.length === 1 && first) {
    if (first.kind === 'image') return 'Photo';
    if (first.kind === 'video') return 'Video';
    return first.fileName;
  }
  if (attachments.every((a) => a.kind === 'image')) return `${attachments.length} photos`;
  if (attachments.every((a) => a.kind === 'video')) return `${attachments.length} videos`;
  return `${attachments.length} files`;
}

/** The text to show for a message in a list: its words, or what it carries. */
export function messagePreview(message: {
  body: string;
  attachments?: Pick<AttachmentDto, 'kind' | 'fileName'>[];
}): string {
  if (message.body) return message.body;
  const summary = attachmentSummary(message.attachments ?? []);
  return summary ? `📎 ${summary}` : '';
}
