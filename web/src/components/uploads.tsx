'use client';
// Document upload: camera or gallery on phones, file picker on desktop. Photos are shrunk on the
// device first (phone photos are 3–8 MB; 1600px JPEG is ~300 KB), which also saves mobile data.
import { useActionState, useRef, useState, startTransition } from 'react';
import type { FormState } from '@/lib/forms';
import { useT } from '@/lib/i18n/client';
import { toast, useOnline } from './client';
import { kindOf } from '@/lib/preview-kind';
import { PreviewButton } from './preview';
import { Alert, buttonClass, fmtDateTime } from './ui';

async function shrinkImage(file: File, maxSide = 1600): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/png' && file.size < 500_000) return file;
  const img = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (scale === 1 && file.size < 1_000_000) return file;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
  return blob ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
}

export type DocRow = { id: string; label: string; file_name: string; mime_type: string; size_bytes: number; created_at: string | Date; uploaded_by_name: string | null };

export function Documents({ action, docs, labels, canUpload, imageOnly }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  docs: DocRow[];
  labels: string[];
  canUpload: boolean;
  imageOnly?: boolean;
}) {
  // Success shows as a toast: the page refreshes after saving and may remove this uploader (a bill attached once).
  const [state, formAction, pending] = useActionState(async (s: FormState, fd: FormData) => {
    const r = await action(s, fd);
    if (r?.ok) toast.success(r.ok);
    return r;
  }, undefined);
  const [busy, setBusy] = useState(false);
  const online = useOnline();
  const form = useRef<HTMLFormElement>(null);
  const t = useT();
  const docLabel = (l: string) => t.dyn(`master.doc.${l}`, l); // stored in English; shown translated

  return (
    <div className="space-y-4">
      {docs.length === 0 ? <p className="text-muted">{t('master.docs.none')}</p> : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {docs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="min-w-0 flex-1">
                <a href={`/api/v1/documents/${d.id}`} target="_blank" rel="noopener" className="break-all font-semibold text-brand-700 underline">
                  {d.label ? docLabel(d.label) : d.file_name}
                </a>
                <p className="text-sm text-muted">{d.mime_type === 'application/pdf' ? 'PDF' : t('master.docs.photo')} · {Math.ceil(d.size_bytes / 1024)} KB · {fmtDateTime(d.created_at, t.locale)}{d.uploaded_by_name ? ` · ${d.uploaded_by_name}` : ''}</p>
              </div>
              <PreviewButton compact href={`/api/v1/documents/${d.id}`} kind={kindOf(d.mime_type)} title={d.label ? docLabel(d.label) : d.file_name} fileName={d.file_name} size={d.size_bytes} mime={d.mime_type} />
            </li>
          ))}
        </ul>
      )}
      {canUpload && (
        <form ref={form} className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const file = fd.get('file');
          if (!(file instanceof File) || !file.size) return;
          setBusy(true);
          try { fd.set('file', await shrinkImage(file)); } finally { setBusy(false); }
          startTransition(() => formAction(fd));
          form.current?.reset();
        }}>
          {state?.error && <Alert>{state.error}</Alert>}
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <div>
              <label htmlFor="doc-label" className="mb-1.5 block font-medium">{t('master.docs.what')}</label>
              <select id="doc-label" name="label" className="block min-h-12 w-full rounded-xl border border-stone-300 bg-white px-4">
                {labels.map((l) => <option key={l} value={l}>{docLabel(l)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="doc-file" className="mb-1.5 block font-medium">{t('master.docs.photoOrPdf')}</label>
              <input id="doc-file" name="file" type="file" required accept={imageOnly ? 'image/*' : 'image/*,application/pdf'}
                className="block min-h-12 w-full rounded-xl border border-stone-300 bg-white px-3 py-2.5 file:mr-3 file:rounded-lg file:border-0 file:bg-stone-100 file:px-3 file:py-1.5" />
            </div>
            <button type="submit" disabled={pending || busy || !online} className={buttonClass('secondary')}>
              {pending || busy ? t('master.docs.uploading') : !online ? t('master.docs.noInternet') : t('master.docs.upload')}
            </button>
          </div>
          <p className="text-sm text-muted">{t('master.docs.help')}</p>
        </form>
      )}
    </div>
  );
}
