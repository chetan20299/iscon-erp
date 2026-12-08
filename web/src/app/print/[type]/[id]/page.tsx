import type { Metadata } from 'next';
import { PrintDoc } from '@/components/print-doc';
import { loadPrintDoc } from '@/lib/print-docs';
import { PrintToolbar } from '../../toolbar';

type Props = { params: Promise<{ type: string; id: string }>; searchParams: Promise<{ embed?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { type, id } = await params;
  const { data } = await loadPrintDoc(type, id);
  // The browser suggests this as the PDF file name.
  return { title: { absolute: `${data.title} ${data.meta[0]?.[1] ?? ''}`.trim() }, robots: { index: false } };
}

/** /print/<type>/<id>: the document on a clean A4 page. ?embed=1 (inside the preview popup) skips the toolbar and auto-print. */
export default async function PrintPage({ params, searchParams }: Props) {
  const { type, id } = await params;
  const embed = (await searchParams).embed === '1';
  const { data, back } = await loadPrintDoc(type, id);
  return (
    <>
      {!embed && <PrintToolbar back={back} auto />}
      <PrintDoc d={data} />
    </>
  );
}
