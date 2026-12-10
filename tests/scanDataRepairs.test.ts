import { beforeEach, describe, expect, it } from 'vitest';

import {
  markScanDataRepairApplied,
  nextScanDataRepair,
  resolvePendingScanDataRepair,
} from '../utils/scanDataRepairs';

// Wallets that committed past 635481 while the server indexes stopped there never saw
// blocks 635481-635999; they must rewind once, and only after the server range is complete.
const health = (incompleteChunks: unknown) =>
  (async () => ({ json: async () => ({ incompleteChunks }) })) as unknown as typeof fetch;

describe('scan data repairs', () => {
  beforeEach(() => localStorage.clear());

  it('rewinds only wallets that committed past the gap, once', () => {
    expect(nextScanDataRepair('w1', 635481)).toBeNull();
    expect(nextScanDataRepair('w1', 635482)?.fromHeight).toBe(635000);
    markScanDataRepairApplied('w1', 'csp-635000-getblocks-cap');
    expect(nextScanDataRepair('w1', 636900)).toBeNull();
    expect(nextScanDataRepair('w2', 636900)?.id).toBe('csp-635000-getblocks-cap');
  });

  it('waits until the server reports the range complete', async () => {
    expect(await resolvePendingScanDataRepair('w', 636900, health([{ start: 635000, end: 635999 }]))).toBeNull();
    expect(await resolvePendingScanDataRepair('w', 636900, health(undefined))).toBeNull();
    expect((await resolvePendingScanDataRepair('w', 636900, health([{ start: 600000, end: 600999 }])))?.fromHeight).toBe(635000);
  });
});
