import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// Chunk 635000 shipped for two days with records ending at 635480; the bundle and the heal
// must see that from the CSP records alone (desktop chunks carry no coverage record).
const require = createRequire(import.meta.url);
const { readCspRecordSpan, isCspChunkComplete } = require('../utils/cspChunkSpan.cjs');

function record(height: number, coinbase: boolean, additional: boolean): Buffer {
  const head = Buffer.alloc(37);
  head.writeUInt32LE(height, 32);
  head[36] = coinbase ? 1 : 0;
  const inputs = coinbase ? Buffer.alloc(0) : Buffer.concat([Buffer.from([1, 0]), Buffer.alloc(32)]);
  const output = Buffer.concat([Buffer.alloc(37), Buffer.from([additional ? 1 : 0]), additional ? Buffer.alloc(32) : Buffer.alloc(0)]);
  return Buffer.concat([head, inputs, Buffer.from([1, 0]), output]);
}

function csp(heights: number[]): Buffer {
  const header = Buffer.alloc(12);
  header.write('CSP\x06', 0, 'latin1');
  header.writeUInt32LE(heights[0] ?? 0, 4);
  header.writeUInt32LE(heights.length, 8);
  return Buffer.concat([header, ...heights.map((h, i) => record(h, i % 2 === 0, i % 3 === 0))]);
}

describe('CSP chunk record span', () => {
  it('accepts a chunk whose records run from its first block to its last', () => {
    const span = readCspRecordSpan(csp([1000, 1000, 1001, 1002]));
    expect(span).toEqual({ txCount: 4, firstHeight: 1000, lastHeight: 1002, exact: true });
    expect(isCspChunkComplete(span, 1000, 1002)).toBe(true);
  });

  it('rejects a chunk cut short or truncated', () => {
    expect(isCspChunkComplete(readCspRecordSpan(csp([])), 0, 999)).toBe(false);
    expect(isCspChunkComplete(readCspRecordSpan(csp([1000, 1001])), 1000, 1002)).toBe(false);
    const full = csp([1000, 1001, 1002]);
    expect(isCspChunkComplete(readCspRecordSpan(full.subarray(0, full.length - 5)), 1000, 1002)).toBe(false);
  });
});
