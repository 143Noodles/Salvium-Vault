// Server index ranges that were once served incomplete and have since been repaired. A wallet
// that committed past `gapStart` while a range was short never saw those blocks: it is
// rewound once to `fromHeight` through the reorg rollback, then the normal sync rescans.
export interface ScanDataRepair {
  id: string;
  fromHeight: number;
  gapStart: number;
  toHeight: number;
}

export const SCAN_DATA_REPAIRS: ScanDataRepair[] = [
  // getblocks.bin replies cap near 100 MiB: blocks 635481-635999 were missing from the
  // receive, spend and stake indexes from 8 Dec 2026 until the 10 Dec repair.
  { id: 'csp-635000-getblocks-cap', fromHeight: 635000, gapStart: 635481, toHeight: 635999 },
];

const STORAGE_KEY = 'salvium_scan_data_repairs_v1';

type AppliedRepairs = Record<string, string[]>;

const readApplied = (): AppliedRepairs => {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export function markScanDataRepairApplied(walletKey: string, repairId: string): void {
  try {
    const applied = readApplied();
    const ids = new Set(applied[walletKey] || []);
    ids.add(repairId);
    applied[walletKey] = [...ids];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(applied));
  } catch {
    // Storage unavailable: the rewind may repeat once, which only rescans the range again.
  }
}

// walletHeight is the next block to scan, so a wallet holding gapStart or below has not
// committed any block of the gap yet and needs nothing.
export function nextScanDataRepair(
  walletKey: string,
  walletHeight: number,
  repairs: ScanDataRepair[] = SCAN_DATA_REPAIRS,
): ScanDataRepair | null {
  if (!walletKey || !(walletHeight > 0)) return null;
  const applied = new Set(readApplied()[walletKey] || []);
  const pending = repairs
    .filter((r) => !applied.has(r.id) && walletHeight > r.gapStart)
    .sort((a, b) => a.fromHeight - b.fromHeight);
  return pending[0] || null;
}

// Rewind only once the server serves the range complete; otherwise the rescan would read the
// same short data and the repair would be spent for nothing. Any doubt defers to a later sync.
export async function resolvePendingScanDataRepair(
  walletKey: string,
  walletHeight: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ScanDataRepair | null> {
  const repair = nextScanDataRepair(walletKey, walletHeight);
  if (!repair) return null;
  try {
    const response = await fetchImpl('/api/index-health', { cache: 'no-store' });
    const health = await response.json();
    if (!Array.isArray(health?.incompleteChunks)) return null;
    const blocked = health.incompleteChunks.some(
      (c: { start?: number; end?: number }) => Number(c?.start) <= repair.toHeight && Number(c?.end) >= repair.fromHeight,
    );
    return blocked ? null : repair;
  } catch {
    return null;
  }
}
