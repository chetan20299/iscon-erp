// App icons generated at build/request time, so there are no binary assets to maintain.
import { ImageResponse } from 'next/og';

const SIZES = new Set([180, 192, 512]);

export async function GET(req: Request, { params }: { params: Promise<{ size: string }> }) {
  const size = Number((await params).size);
  if (!SIZES.has(size)) return new Response('Not found', { status: 404 });
  const maskable = new URL(req.url).searchParams.has('maskable');
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: '#c2410c', borderRadius: maskable || size === 180 ? 0 : size * 0.22 }}>
        <div style={{ color: 'white', fontSize: size * (maskable ? 0.32 : 0.42), fontWeight: 800, letterSpacing: -2 }}>FE</div>
      </div>
    ),
    { width: size, height: size, headers: { 'Cache-Control': 'public, max-age=604800, immutable' } },
  );
}
