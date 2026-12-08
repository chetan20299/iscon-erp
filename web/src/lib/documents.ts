// File attachments (vendor GST certificates, product photos, …). Private to the tenant via RLS.
import { createHash } from 'node:crypto';
import type { Tx } from './db';
import { UserError } from './errors';

export const MAX_FILE_BYTES = 4 * 1024 * 1024; // Vercel's request limit is 4.5 MB
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
export type EntityType = 'vendor' | 'product' | 'warehouse' | 'outlet' | 'tenant' | 'purchase_invoice' | 'vendor_payment' | 'goods_receipt' | 'franchise_payment' | 'expense' | 'investigation';

/** Checks the file's real bytes, not just its claimed type. */
function sniff(buf: Buffer): string | null {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}

export async function saveDocument(tx: Tx, a: {
  tenantId: string; userId: string; entityType: EntityType; entityId: string; label: string; file: File;
}): Promise<string> {
  if (!a.file.size) throw new UserError('Please choose a file.');
  if (a.file.size > MAX_FILE_BYTES) throw new UserError('File is too large. Maximum is 4 MB.');
  const buf = Buffer.from(await a.file.arrayBuffer());
  const mime = sniff(buf);
  if (!mime || !TYPES.has(mime)) throw new UserError('Only photos (JPG, PNG, WebP) and PDF files are allowed.');
  const name = a.file.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
  const [doc] = await tx<{ id: string }[]>`
    INSERT INTO documents (tenant_id, entity_type, entity_id, label, file_name, mime_type, size_bytes, sha256, uploaded_by)
    VALUES (${a.tenantId}, ${a.entityType}, ${a.entityId}, ${a.label.slice(0, 100)}, ${name}, ${mime}, ${buf.length},
            ${createHash('sha256').update(buf).digest('hex')}, ${a.userId})
    RETURNING id`;
  await tx`INSERT INTO document_blobs (document_id, tenant_id, content) VALUES (${doc.id}, ${a.tenantId}, ${buf})`;
  return doc.id;
}

export function listDocuments(tx: Tx, entityType: EntityType, entityId: string) {
  return tx<{ id: string; label: string; file_name: string; mime_type: string; size_bytes: number; created_at: Date; uploaded_by_name: string | null }[]>`
    SELECT d.id, d.label, d.file_name, d.mime_type, d.size_bytes, d.created_at, u.full_name AS uploaded_by_name
    FROM documents d LEFT JOIN users u ON u.id = d.uploaded_by
    WHERE d.entity_type = ${entityType} AND d.entity_id = ${entityId} AND d.status = 'active'
    ORDER BY d.created_at DESC`;
}
