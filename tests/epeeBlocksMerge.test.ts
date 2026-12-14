import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// The daemon ends a getblocks.bin reply near 100 MiB, so a chunk of large blocks arrives in
// pages. 635000-635999 came back as 483 blocks and server coverage stalled at 635480 until
// the pages were spliced.
const require = createRequire(import.meta.url);
const { readGetBlocksPage, mergeGetBlocksPages } = require('../utils/epeeBlocksMerge.cjs');

const varint = (n: number) => Buffer.from([n << 2]);
const name = (s: string) => Buffer.concat([Buffer.from([s.length]), Buffer.from(s)]);
const str = (s: string) => Buffer.concat([varint(s.length), Buffer.from(s)]);
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const obj = (field: string, value: string) => Buffer.concat([varint(1), name(field), Buffer.from([10]), str(value)]);

function reply(start: number, count: number, withIndices = true): Buffer {
  const heights = Array.from({ length: count }, (_, i) => start + i);
  const fields = [
    Buffer.concat([name('blocks'), Buffer.from([0x8c]), varint(count), ...heights.map((h) => obj('block', `b${h}`))]),
    Buffer.concat([name('current_height'), Buffer.from([5]), u64(5000)]),
    Buffer.concat([name('start_height'), Buffer.from([5]), u64(start)]),
    Buffer.concat([name('status'), Buffer.from([10]), str('OK')]),
  ];
  if (withIndices) {
    fields.push(Buffer.concat([name('output_indices'), Buffer.from([0x8c]), varint(count), ...heights.map((h) => obj('indices', `i${h}`))]));
    fields.push(Buffer.concat([name('asset_type_output_indices'), Buffer.from([0x8c]), varint(count), ...heights.map((h) => obj('indices', `asset${h}`))]));
  }
  return Buffer.concat([Buffer.from([1, 0x11, 1, 1, 1, 1, 2, 1, 1]), varint(fields.length), ...fields]);
}

describe('getblocks.bin page splicing', () => {
  it('re-emits a single page byte for byte', () => {
    const page = reply(1000, 5);
    expect(mergeGetBlocksPages([page], 1000, 1999).buffer.equals(page)).toBe(true);
  });

  it('splices consecutive pages and drops blocks past the requested end', () => {
    const merged = mergeGetBlocksPages([reply(1000, 3), reply(1003, 10)], 1000, 1006);
    expect(merged.blockCount).toBe(7);
    expect(merged.buffer.equals(reply(1000, 7))).toBe(true);
    expect(readGetBlocksPage(merged.buffer)).toMatchObject({ blockCount: 7, startHeight: 1000, currentHeight: 5000 });
  });

  it('refuses pages that are not contiguous or disagree on output indices', () => {
    expect(() => mergeGetBlocksPages([reply(1000, 3), reply(1004, 2)], 1000, 1999)).toThrow(/expected 1003/);
    expect(() => mergeGetBlocksPages([reply(1000, 3), reply(1003, 2, false)], 1000, 1999)).toThrow(/output_indices/);
  });
});
