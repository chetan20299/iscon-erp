'use client';
// Last-resort screen if the root layout itself fails. Plain HTML: the app's CSS may not be loaded.
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: '100dvh', display: 'grid', placeItems: 'center', background: '#082a1f', color: '#fbf5e9', fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: 24 }}>
        <div>
          <h1 style={{ fontSize: 24 }}>Something went wrong</h1>
          <p style={{ opacity: 0.8 }}>Nothing was changed. Please try again.</p>
          <button onClick={retry} style={{ marginTop: 16, minHeight: 48, padding: '0 24px', borderRadius: 999, border: 0, background: '#f2951b', color: '#082a1f', fontWeight: 700, fontSize: 16 }}>Try again</button>
        </div>
      </body>
    </html>
  );
}
