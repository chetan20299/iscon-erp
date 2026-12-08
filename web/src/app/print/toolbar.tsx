'use client';
// Toolbar above the A4 sheet (hidden when printing). Starts the print dialog once the logo and fonts are in,
// so "Save as PDF" works the same on desktop, Android Chrome and iPhone Safari.
import { useEffect } from 'react';
import { Icon } from '@/components/icon';
import { buttonClass } from '@/components/ui';

export function PrintToolbar({ back, auto }: { back: string; auto: boolean }) {
  useEffect(() => {
    if (!auto) return;
    let cancelled = false;
    (async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
      if (!cancelled) window.print();
    })();
    return () => { cancelled = true; };
  }, [auto]);
  return (
    <div className="print-toolbar mx-auto mb-4 flex max-w-[210mm] flex-wrap items-center gap-2">
      <a href={back} className={buttonClass('secondary')}><Icon name="back" className="h-5 w-5" />Back</a>
      <button type="button" onClick={() => window.print()} className={buttonClass('primary')}><Icon name="receipt" className="h-5 w-5" />Print / Save as PDF</button>
      <p className="min-w-[12rem] flex-1 text-sm text-stone-600">In the print window choose <strong>Save as PDF</strong> (on iPhone: Share → Print, then pinch out → Share → Save to Files).</p>
    </div>
  );
}
