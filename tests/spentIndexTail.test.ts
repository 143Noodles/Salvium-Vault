import { describe, it, expect } from 'vitest';
// @ts-ignore CommonJS server helper
import tailMod from '../utils/spentIndexTail.cjs';

const {
  SPENT_INDEX_BIN_RECORD_SIZE,
  rebuildSpentIndexBinFrom,
  replaceSpentIndexTail,
} = tailMod;

function makeKi(n: number): string {
  return n.toString(16).padStart(64, '0');
}

function buildState(entries: Array<{ ki: string; h: number; tx?: string; idx?: number }>, lastScannedHeight: number) {
  const spends = new Map<string, { tx: string; h: number; idx: number }>();
  const byHeight: Array<{ ki: string; tx: string; h: number; idx: number }> = [];
  for (const e of entries) {
    const rec = { ki: e.ki, tx: e.tx || `tx-${e.h}`, h: e.h, idx: e.idx || 0 };
    spends.set(e.ki, { tx: rec.tx, h: rec.h, idx: rec.idx });
    byHeight.push(rec);
  }
  byHeight.sort((a, b) => a.h - b.h);
  const bin = rebuildSpentIndexBinFrom(byHeight);
  return { spends, byHeight, bin, lastScannedHeight };
}

function activeBytes(bin: { buf: Buffer; len: number }): Buffer {
  return bin.buf.subarray(0, bin.len);
}

describe('spentIndexTail.replaceSpentIndexTail', () => {
  it('atomically replaces the tail chunk without exposing rolled-back state or mutating the prior buffer', () => {
    const state = buildState([
      { ki: makeKi(1), h: 636998 },
      { ki: makeKi(2), h: 636999 },
      { ki: makeKi(3), h: 637000 },
      { ki: makeKi(4), h: 637235 },
    ], 637235);

    // Simulate an in-flight HTTP response holding a subarray view of the old buffer.
    const inflightSlice = state.bin.buf.subarray(0, state.bin.len);
    const inflightSnapshot = Buffer.from(inflightSlice);

    const swap = replaceSpentIndexTail({
      spends: state.spends,
      byHeight: state.byHeight,
      bin: state.bin,
      cutoff: 637000,
      incomingEntries: [
        { key_image: makeKi(3), tx_hash: 'tx-637000', height: 637000, tx_index: 0 },
        { key_image: makeKi(4), tx_hash: 'tx-637235', height: 637235, tx_index: 0 },
        { key_image: makeKi(5), tx_hash: 'tx-637236', height: 637236, tx_index: 0 },
      ],
      newLastScannedHeight: 637236,
      currentLastScannedHeight: state.lastScannedHeight,
    });

    expect(swap.usedFastPath).toBe(true);
    expect(swap.removedCount).toBe(2);
    expect(swap.addedCount).toBe(3);
    expect(swap.lastScannedHeight).toBe(637236);
    expect(state.spends.size).toBe(5);
    expect(swap.byHeight.map((e: any) => e.h)).toEqual([636998, 636999, 637000, 637235, 637236]);
    expect(swap.bin.len).toBe(5 * SPENT_INDEX_BIN_RECORD_SIZE);

    // Byte-identical to full rebuild.
    const expected = rebuildSpentIndexBinFrom(swap.byHeight);
    expect(activeBytes(swap.bin).equals(activeBytes(expected))).toBe(true);

    // Prior buffer was not mutated (safe for in-flight HTTP responses).
    expect(swap.bin.buf).not.toBe(state.bin.buf);
    expect(inflightSlice.equals(inflightSnapshot)).toBe(true);
  });

  it('cleanly drops orphaned spends on a tail reorg and shrinking chain', () => {
    const state = buildState([
      { ki: makeKi(10), h: 636999 },
      { ki: makeKi(11), h: 637100 },
      { ki: makeKi(12), h: 637235 },
      { ki: makeKi(13), h: 637236 },
    ], 637236);

    const swap = replaceSpentIndexTail({
      spends: state.spends,
      byHeight: state.byHeight,
      bin: state.bin,
      cutoff: 637000,
      incomingEntries: [
        { key_image: makeKi(11), tx_hash: 'tx-11', height: 637100, tx_index: 0 },
        { key_image: makeKi(99), tx_hash: 'tx-reorg', height: 637234, tx_index: 0 },
      ],
      newLastScannedHeight: 637234,
      currentLastScannedHeight: state.lastScannedHeight,
    });

    expect(swap.usedFastPath).toBe(true);
    expect(swap.lastScannedHeight).toBe(637234);
    expect(state.spends.has(makeKi(12))).toBe(false);
    expect(state.spends.has(makeKi(13))).toBe(false);
    expect(state.spends.has(makeKi(99))).toBe(true);
    expect(activeBytes(swap.bin).equals(activeBytes(rebuildSpentIndexBinFrom(swap.byHeight)))).toBe(true);
  });

  it('handles explicit rollback with empty incoming entries without mutating old buffer', () => {
    const state = buildState([
      { ki: makeKi(1), h: 636999 },
      { ki: makeKi(2), h: 637000 },
      { ki: makeKi(3), h: 637001 },
    ], 637001);

    const oldView = state.bin.buf.subarray(0, state.bin.len);
    const oldCopy = Buffer.from(oldView);

    const swap = replaceSpentIndexTail({
      spends: state.spends,
      byHeight: state.byHeight,
      bin: state.bin,
      cutoff: 637000,
      incomingEntries: [],
      newLastScannedHeight: null,
      currentLastScannedHeight: state.lastScannedHeight,
    });

    expect(swap.usedFastPath).toBe(true);
    expect(swap.removedCount).toBe(2);
    expect(swap.addedCount).toBe(0);
    expect(swap.lastScannedHeight).toBe(636999);
    expect(state.spends.size).toBe(1);
    expect(swap.bin.len).toBe(1 * SPENT_INDEX_BIN_RECORD_SIZE);
    expect(activeBytes(swap.bin).equals(activeBytes(rebuildSpentIndexBinFrom(swap.byHeight)))).toBe(true);
    expect(oldView.equals(oldCopy)).toBe(true);
  });

  it('reuses buffer when tail chunk has no spends before or after', () => {
    const state = buildState([
      { ki: makeKi(1), h: 637999 },
    ], 638000);

    const swap = replaceSpentIndexTail({
      spends: state.spends,
      byHeight: state.byHeight,
      bin: state.bin,
      cutoff: 638000,
      incomingEntries: [],
      newLastScannedHeight: 638001,
      currentLastScannedHeight: state.lastScannedHeight,
    });

    expect(swap.usedFastPath).toBe(true);
    expect(swap.bin).toBe(state.bin);
    expect(swap.lastScannedHeight).toBe(638001);
  });

  it('purely appends when cutoff is null (crossing into a new chunk)', () => {
    const state = buildState([
      { ki: makeKi(1), h: 636998 },
      { ki: makeKi(2), h: 636999 },
    ], 636999);

    const swap = replaceSpentIndexTail({
      spends: state.spends,
      byHeight: state.byHeight,
      bin: state.bin,
      cutoff: null,
      incomingEntries: [
        { key_image: makeKi(3), tx_hash: 'tx-3', height: 637001, tx_index: 0 },
        { key_image: makeKi(4), tx_hash: 'tx-4', height: 637000, tx_index: 0 },
        { key_image: makeKi(2), tx_hash: 'dup', height: 636999, tx_index: 0 },
      ],
      newLastScannedHeight: 637001,
      currentLastScannedHeight: state.lastScannedHeight,
    });

    expect(swap.usedFastPath).toBe(true);
    expect(swap.addedCount).toBe(2);
    expect(swap.byHeight.map((e: any) => e.h)).toEqual([636998, 636999, 637000, 637001]);
    expect(swap.lastScannedHeight).toBe(637001);
    expect(activeBytes(swap.bin).equals(activeBytes(rebuildSpentIndexBinFrom(swap.byHeight)))).toBe(true);
  });

  it('falls back safely to full rebuild if incoming heights are out of order', () => {
    const state = buildState([
      { ki: makeKi(1), h: 636999 },
      { ki: makeKi(2), h: 637005 },
    ], 637005);

    const swap = replaceSpentIndexTail({
      spends: state.spends,
      byHeight: state.byHeight,
      bin: state.bin,
      cutoff: 637000,
      incomingEntries: [
        { key_image: makeKi(3), tx_hash: 'old-backfill', height: 636500, tx_index: 0 },
        { key_image: makeKi(4), tx_hash: 'tail', height: 637006, tx_index: 0 },
      ],
      newLastScannedHeight: 637006,
      currentLastScannedHeight: state.lastScannedHeight,
    });

    expect(swap.usedFastPath).toBe(false);
    expect(swap.byHeight.map((e: any) => e.h)).toEqual([636500, 636999, 637006]);
    expect(activeBytes(swap.bin).equals(activeBytes(rebuildSpentIndexBinFrom(swap.byHeight)))).toBe(true);
  });
});

