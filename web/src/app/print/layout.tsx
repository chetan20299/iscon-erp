// Printable documents: outside the app shell (no menu, header or bottom bar), A4 print CSS.
import './print.css';

export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return <div className="print-page min-h-dvh bg-stone-200 px-2 py-4 sm:px-6 sm:py-8">{children}</div>;
}
