import { useId, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { Bold, Code, FileCode2, FileText, ImagePlus, Italic, Link2, List, Music, Paperclip, Video, X } from 'lucide-react';
import { field } from './mail';
import { RichMessage } from './rich-message';
import { cn } from './utils';

export type MediaAttachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
  kind: 'image' | 'audio' | 'video' | 'file';
};

const MAX_MEDIA_DATA_URL_CHARS = 85_000;

function mediaKind(mime: string): MediaAttachment['kind'] {
  if (/^image\/(png|jpeg|gif|webp)$/.test(mime)) return 'image';
  if (/^audio\/(mpeg|mp3|wav|ogg|webm|aac|mp4)$/.test(mime)) return 'audio';
  if (/^video\/(mp4|webm|ogg)$/.test(mime)) return 'video';
  return 'file';
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(blob);
  });
}

async function compressImage(file: File): Promise<string> {
  const raw = await readAsDataUrl(file);
  if (raw.length <= 48_000 || file.type === 'image/gif') return raw;
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image'));
    el.src = raw;
  });
  const scale = Math.min(1, 1280 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return raw;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const q of [0.82, 0.65, 0.45]) {
    const out = canvas.toDataURL('image/webp', q);
    if (out.length <= MAX_MEDIA_DATA_URL_CHARS) return out;
  }
  return canvas.toDataURL('image/jpeg', 0.55);
}

export async function prepareMediaAttachment(file: File): Promise<MediaAttachment> {
  const kind = mediaKind(file.type || 'application/octet-stream');
  const raw = kind === 'image' ? await compressImage(file) : await readAsDataUrl(file);
  const dataUrl = kind === 'file' ? raw.replace(/^data:[^,]*,/, 'data:application/octet-stream;base64,') : raw;
  if (dataUrl.length > MAX_MEDIA_DATA_URL_CHARS) {
    throw new Error(`${file.name} exceeds the 85 KB relay-safe media limit.`);
  }
  return {
    id: crypto.randomUUID(),
    name: file.name || 'attachment',
    mime: file.type || 'application/octet-stream',
    size: file.size,
    dataUrl,
    kind,
  };
}

export function formatAttachmentMarkdown(a: MediaAttachment): string {
  const safeName = a.name.replace(/[\[\]\(\)\r\n]/g, '_');
  if (a.kind === 'image') return `![${safeName}](${a.dataUrl})`;
  return `[Media: ${safeName} (${a.mime})](${a.dataUrl})`;
}

export function useMediaDraft(onError: (msg: string) => void) {
  const [attachments, setAttachments] = useState<MediaAttachment[]>([]);
  const [mediaNotice, setMediaNotice] = useState('');
  async function addFiles(files: FileList | File[]) {
    onError('');
    const added: MediaAttachment[] = [];
    for (const f of Array.from(files)) {
      try { added.push(await prepareMediaAttachment(f)); } catch (e) { onError((e as Error).message); }
    }
    if (added.length) {
      setAttachments(old => [...old, ...added]);
      setMediaNotice(`Attached ${added.map(a => a.name).join(', ')}`);
    }
  }
  function removeAttachment(id: string) {
    setAttachments(old => old.filter(a => a.id !== id));
    setMediaNotice('Attachment removed');
  }
  function clearAttachments() {
    setAttachments([]);
    setMediaNotice('');
  }
  return { attachments, mediaNotice, addFiles, removeAttachment, clearAttachments };
}

export const hasDraftContent = (body: string, attachments: MediaAttachment[]) => Boolean(body.trim() || attachments.length);

/** Text and each file travel as separate messages so a failing file never blocks the text. */
export function buildOutgoingParts(body: string, attachments: MediaAttachment[]): {id: string; body: string}[] {
  const parts = [...(body.trim() ? [{id: 'text', body: body.trim()}] : []), ...attachments.map(a => ({id: a.id, body: formatAttachmentMarkdown(a)}))];
  for (const p of parts) if (p.body.length > 128 * 1024) throw Error((p.id === 'text' ? 'Text' : 'An attachment') + ' exceeds 128 KiB. Shorten it or send the file with nexus_transfer_file.');
  return parts;
}

export function threadMeta(t?: { key: string; label: string; project?: string }) {
  return { thread: t && t.key !== 'general' ? t.label : undefined, project: t?.project };
}

export function ActiveThreadTag({ thread }: { thread?: { label: string; project?: string } }) {
  if (!thread) return null;
  return <span className="nw-thread-badge" title="Active thread">{thread.project ? `${thread.project} · ` : ''}{thread.label}</span>;
}

function applyFormat(
  el: HTMLTextAreaElement | null,
  body: string,
  change: (v: string) => void,
  before: string,
  after: string,
  placeholder: string,
) {
  if (!el) {
    change(body + before + placeholder + after);
    return;
  }
  const start = el.selectionStart ?? body.length;
  const end = el.selectionEnd ?? body.length;
  const selected = body.slice(start, end) || placeholder;
  const next = body.slice(0, start) + before + selected + after + body.slice(end);
  change(next);
  requestAnimationFrame(() => {
    el.focus();
    const cursorStart = start + before.length;
    el.setSelectionRange(cursorStart, cursorStart + selected.length);
  });
}

function AttachmentChip({ item, onRemove }: { item: MediaAttachment; onRemove: () => void }) {
  const Icon = item.kind === 'audio' ? Music : item.kind === 'video' ? Video : FileText;
  return (
    <div className="nw-attachment-chip">
      {item.kind === 'image' ? (
        <img src={item.dataUrl} alt={item.name} className="nw-attachment-thumb" />
      ) : (
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <span className="min-w-0 truncate text-xs" title={item.name}>{item.name}</span>
      <button type="button" className="nw-attachment-remove" aria-label={`Remove ${item.name}`} onClick={onRemove}>
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export function RichComposerEditor({
  preview,
  body,
  attachments,
  disabled,
  change,
  onAddFiles,
  onRemoveAttachment,
  send,
}: {
  preview: boolean;
  body: string;
  attachments: MediaAttachment[];
  disabled: boolean;
  change: (value: string) => void;
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveAttachment: (id: string) => void;
  send: () => void;
}) {
  const textareaId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [dragging, setDragging] = useState(false);

  const previewText = [body.trim(), ...attachments.map(formatAttachmentMarkdown)].filter(Boolean).join('\n\n');

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (!disabled && e.dataTransfer?.files?.length) onAddFiles(e.dataTransfer.files);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = e.clipboardData?.files;
    if (!disabled && files?.length) {
      e.preventDefault();
      onAddFiles(files);
    }
  };

  return (
    <div
      className={cn('nw-rich-editor', dragging && 'nw-rich-editor-drop')}
      onDragOver={e => { if (!disabled) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
    >
      <div role="toolbar" aria-label="Message formatting" aria-controls={textareaId} className="nw-editor-toolbar">
        <div role="group" aria-label="Text style" className="nw-toolbar-group">
          <button type="button" aria-label="Bold" title="Bold" disabled={disabled || preview} onClick={() => applyFormat(textareaRef.current, body, change, '**', '**', 'bold text')}><Bold className="size-3.5" aria-hidden="true" /></button>
          <button type="button" aria-label="Italic" title="Italic" disabled={disabled || preview} onClick={() => applyFormat(textareaRef.current, body, change, '*', '*', 'italic text')}><Italic className="size-3.5" aria-hidden="true" /></button>
          <button type="button" aria-label="Inline code" title="Inline code" disabled={disabled || preview} onClick={() => applyFormat(textareaRef.current, body, change, '`', '`', 'code')}><Code className="size-3.5" aria-hidden="true" /></button>
          <button type="button" aria-label="Code block" title="Code block" disabled={disabled || preview} onClick={() => applyFormat(textareaRef.current, body, change, '\n```\n', '\n```\n', 'code')}><FileCode2 className="size-3.5" aria-hidden="true" /></button>
          <button type="button" aria-label="Bullet list" title="Bullet list" disabled={disabled || preview} onClick={() => applyFormat(textareaRef.current, body, change, '\n- ', '', 'list item')}><List className="size-3.5" aria-hidden="true" /></button>
          <button type="button" aria-label="Link" title="Link" disabled={disabled || preview} onClick={() => applyFormat(textareaRef.current, body, change, '[', '](https://)', 'link text')}><Link2 className="size-3.5" aria-hidden="true" /></button>
        </div>
        <span role="separator" aria-orientation="vertical" className="nw-toolbar-sep" />
        <div role="group" aria-label="Media" className="nw-toolbar-group">
          <button type="button" aria-label="Attach image or media" title="Attach image, audio, video, or file" disabled={disabled} onClick={() => fileInputRef.current?.click()}>
            <ImagePlus className="size-3.5" aria-hidden="true" />
            <span className="text-2xs">Media</span>
          </button>
          <button type="button" aria-label="Attach file" title="Attach file" disabled={disabled} onClick={() => fileInputRef.current?.click()}>
            <Paperclip className="size-3.5" aria-hidden="true" />
          </button>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="sr-only"
          aria-label="Choose image or media files"
          onChange={e => { if (e.target.files?.length) onAddFiles(e.target.files); e.target.value = ''; }}
        />
      </div>

      {attachments.length > 0 && (
        <div className="nw-attachment-tray" aria-label="Attached media">
          {attachments.map(a => <AttachmentChip key={a.id} item={a} onRemove={() => onRemoveAttachment(a.id)} />)}
        </div>
      )}

      {preview ? (
        <div className="chat-draft-preview" role="region" aria-label="Message preview" tabIndex={0}>
          <RichMessage text={previewText || '_Nothing to preview_'} />
        </div>
      ) : (
        <textarea
          ref={textareaRef}
          id={textareaId}
          aria-label="Message"
          title="Ctrl+Enter to send · Paste or drop images/media"
          className={field}
          placeholder="Write a message, paste an image, or drop media…"
          rows={2}
          maxLength={65536}
          disabled={disabled}
          value={body}
          onChange={e => change(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              send();
            }
          }}
        />
      )}
    </div>
  );
}
