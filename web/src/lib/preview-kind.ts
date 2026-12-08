// Plain helper (server and client): which preview a file gets. Kept out of components/preview.tsx, which is
// 'use client' — a server page cannot call a function exported from a client module.
export type PreviewKind = 'image' | 'pdf' | 'page' | 'other';
export const kindOf = (mime: string): PreviewKind => (mime.startsWith('image/') ? 'image' : mime === 'application/pdf' ? 'pdf' : 'other');
