// QR encoder known-answer checks (ISO/IEC 18004 tables and the thonky.com "HELLO WORLD" 1-M worked example).
// Nothing is decoded; the vectors pin the parts a scanner depends on.
import { describe, expect, it } from 'vitest';
import { addEcc, buildMatrix, dataCodewords, encodeData, formatBits, qrMatrix, qrPath, rsEcc, versionBits } from '../src/lib/qr';

const bin = (n: number, w: number) => n.toString(2).padStart(w, '0');

describe('QR known answers', () => {
  it('Reed–Solomon ECC for HELLO WORLD at 1-M', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(rsEcc(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
    expect(addEcc(data, 1)).toEqual([...data, 196, 35, 39, 119, 235, 215, 231, 226, 93, 23]); // one block: no interleave
  });

  it('format bits for level M, masks 0–7', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((m) => bin(formatBits(m), 15))).toEqual([
      '101010000010010', '101000100100101', '101111001111100', '101101101001011',
      '100010111111001', '100000011001110', '100111110010111', '100101010100000',
    ]);
  });

  it('version bits for versions 7–10', () => {
    expect([7, 8, 9, 10].map((v) => bin(versionBits(v), 18))).toEqual([
      '000111110010010100', '001000010110111100', '001001101010011001', '001010010011010011',
    ]);
  });

  it('data capacity at level M and byte-mode data codewords', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(dataCodewords)).toEqual([16, 28, 44, 64, 86, 108, 124, 154, 182, 216]);
    expect(encodeData(new TextEncoder().encode('HELLO WORLD'))).toEqual({
      version: 1,
      codewords: [0x40, 0xb4, 0x84, 0x54, 0xc4, 0xc4, 0xf2, 0x05, 0x74, 0xf5, 0x24, 0xc4, 0x40, 0xec, 0x11, 0xec],
    });
    expect(encodeData(new Uint8Array(213)).version).toBe(10);
    expect(() => encodeData(new Uint8Array(214))).toThrow(/too long/);
  });

  it('matrix: finders, timing, dark module, both format copies and the version blocks', () => {
    const uri = 'otpauth://totp/Iscon%20ERP:someone%40example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Iscon%20ERP&algorithm=SHA1&digits=6&period=30';
    const { version, codewords } = encodeData(new TextEncoder().encode(uri));
    const { modules: m, mask } = buildMatrix(addEcc(codewords, version), version);
    const size = m.length;
    expect(size).toBe(version * 4 + 17);
    const row = (y: number, x0: number, n: number) => m[y].slice(x0, x0 + n).map(Number).join('');
    for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      expect([0, 1, 2, 3, 4, 5, 6].map((k) => row(y + k, x, 7))).toEqual(['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']);
    }
    expect(row(6, 8, size - 16)).toBe('10'.repeat(size / 2).slice(0, size - 16));
    expect(m[size - 8][8]).toBe(true);
    // Format copy 1 (around the top-left finder) and copy 2 (split between the other two), bit 14 first.
    const f = bin(formatBits(mask), 15);
    const copy1 = [0, 1, 2, 3, 4, 5, 7, 8].map((y) => m[y][8]).concat([7, 5, 4, 3, 2, 1, 0].map((x) => m[8][x])).map(Number).reverse().join('');
    const copy2 = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => m[8][size - 1 - i]).concat([8, 9, 10, 11, 12, 13, 14].map((i) => m[size - 15 + i][8])).map(Number).reverse().join('');
    expect(copy1).toBe(f);
    expect(copy2).toBe(f);
    expect(version).toBeGreaterThanOrEqual(7);
    const v = bin(versionBits(version), 18);
    const blockA = Array.from({ length: 18 }, (_, i) => m[Math.floor(i / 3)][size - 11 + (i % 3)]).map(Number).reverse().join('');
    const blockB = Array.from({ length: 18 }, (_, i) => m[size - 11 + (i % 3)][Math.floor(i / 3)]).map(Number).reverse().join('');
    expect(blockA).toBe(v);
    expect(blockB).toBe(v);
  });

  it('same text, same matrix; SVG path has a quiet zone', () => {
    expect(qrMatrix('HELLO WORLD')).toEqual(qrMatrix('HELLO WORLD'));
    const p = qrPath('HELLO WORLD');
    expect(p.size).toBe(21 + 8);
    expect(p.d.startsWith('M4 4h1v1h-1z')).toBe(true); // top-left finder corner after the 4-module margin
  });
});
