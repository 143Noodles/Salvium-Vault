import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { guardEngineSurface } from '../services/walletWorker/WorkerEngine';

describe('spent-pass prevention invariants', () => {
  it('engine tripwire throws on legacy direct-method access under vitest', () => {
    const fake = { call: async () => '', op: async () => '', mirror: {} } as any;
    const guarded = guardEngineSurface(fake);
    expect(typeof guarded.call).toBe('function');
    expect(() => (guarded as any).get_key_images_csv).toThrow(/engine\.call/);
    expect(() => (guarded as any).mark_spent_by_key_images).toThrow(/silent no-op/);
  });

  it('source: spent proof defaults FAIL-CLOSED (no coverage until the pass extends it)', () => {
    const src = readFileSync(resolve(process.cwd(), 'services/CSPScanService.ts'), 'utf8');
    expect(src).toMatch(/let spentIndexEndForProof = startHeight;/);
    expect(src).not.toMatch(/let spentIndexEndForProof = endHeight;/);
  });

  it('source: no typeof-function guards probing wallet handles for WASM methods', () => {
    const src = readFileSync(resolve(process.cwd(), 'services/CSPScanService.ts'), 'utf8');
    const offenders = src.match(/typeof\s+(phase3Wallet|activeWallet|\(wallet as any\))\.[a-z_]+\s*===\s*'function'/g) || [];
    expect(offenders).toEqual([]);
  });
});

import { filterReleasableOptimisticKeyImages } from '../utils/scanPolicy';

describe('optimistic spent reverse-audit mempool protection', () => {
  const kiA = 'a'.repeat(64);
  const kiB = 'b'.repeat(64);
  const txHash1 = '1'.repeat(64);
  const now = 1_800_000_000_000;

  it('protects optimistic key images while the broadcast tx is still in the mempool', () => {
    const res = filterReleasableOptimisticKeyImages({
      candidateKeyImages: [kiA],
      pendingTransactions: [{ txHash: txHash1, status: 'broadcast', timestamp: now - 10 * 60 * 1000, address: 'SC1addr', spentKeyImages: [kiA] }],
      walletAddress: 'SC1addr',
      mempoolTxHashes: new Set([txHash1]),
      nowMs: now,
    });
    expect(res.releasable).toEqual([]);
    expect(res.protectedByMempool).toEqual([kiA]);
  });

  it('protects freshly broadcast optimistic key images during propagation grace', () => {
    const res = filterReleasableOptimisticKeyImages({
      candidateKeyImages: [kiA],
      pendingTransactions: [{ txHash: txHash1, status: 'broadcast', timestamp: now - 30 * 1000, address: 'SC1addr', spentKeyImages: [kiA] }],
      walletAddress: 'SC1addr',
      mempoolTxHashes: new Set(),
      nowMs: now,
    });
    expect(res.releasable).toEqual([]);
    expect(res.protectedByGrace).toEqual([kiA]);
  });

  it('holds optimistic key images during fallback grace if mempool fetch fails', () => {
    const res = filterReleasableOptimisticKeyImages({
      candidateKeyImages: [kiA],
      pendingTransactions: [{ txHash: txHash1, status: 'broadcast', timestamp: now - 5 * 60 * 1000, address: 'SC1addr', spentKeyImages: [kiA] }],
      walletAddress: 'SC1addr',
      mempoolTxHashes: null,
      nowMs: now,
    });
    expect(res.releasable).toEqual([]);
    expect(res.protectedByGrace).toEqual([kiA]);
  });

  it('releases evicted broadcast key images once absent from mempool and past propagation grace', () => {
    const res = filterReleasableOptimisticKeyImages({
      candidateKeyImages: [kiA, kiB],
      pendingTransactions: [{ txHash: txHash1, status: 'broadcast', timestamp: now - 5 * 60 * 1000, address: 'SC1addr', spentKeyImages: [kiA] }],
      walletAddress: 'SC1addr',
      mempoolTxHashes: new Set(),
      nowMs: now,
    });
    expect(res.releasable).toEqual([kiA, kiB]);
  });
});
