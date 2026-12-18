export type RecoveryAction = 'continue' | 'full_rescan' | 'rescan_gaps';

export const DEFAULT_INCREMENTAL_OVERLAP_CHUNKS = 2;
export const DEFAULT_TAIL_SCAN_OVERLAP_BLOCKS = 8;
export const DEFAULT_TAIL_SCAN_MAX_BLOCKS = 500;

export type IncrementalScanProfile = 'overlap' | 'tail';
export type ScanTriggerSessionType = 'background' | 'restore-full-rescan';
export type UnlockScheduledScanFromHeightSource = 'preferred-full-rescan' | 'wallet-cache-height' | 'auto-incremental';

export interface ScanTriggerRequest {
  fromHeight?: number;
  reason: string;
  sessionType: ScanTriggerSessionType;
  sessionId?: string;
}

export interface RestoreRetryResumePolicy {
  resumeFromJournal: boolean;
  fromHeight?: number;
  forceCleanRestoreScan: boolean;
  minResumeHeight?: number;
}

export function resolveRestoreRetryResumePolicy({
  reason,
  sessionType,
  fromHeight,
  forceCleanRestoreScan,
}: {
  reason?: string;
  sessionType?: ScanTriggerSessionType;
  fromHeight?: number;
  forceCleanRestoreScan: boolean;
}): RestoreRetryResumePolicy {
  const resumeFromJournal =
    sessionType === 'restore-full-rescan' &&
    String(reason || '').split('+').includes('restore-retryable-retry');

  if (resumeFromJournal) {
    return {
      resumeFromJournal: true,
      forceCleanRestoreScan: false,
      minResumeHeight: 0,
    };
  }

  return {
    resumeFromJournal: false,
    ...(fromHeight !== undefined ? { fromHeight } : {}),
    forceCleanRestoreScan,
  };
}

export function shouldForceFullScanForMissingWalletCache({
  cacheMissing,
  hadCachedWalletData,
  walletHeight,
}: {
  cacheMissing: boolean;
  hadCachedWalletData: boolean;
  walletHeight: number;
}): boolean {
  if (!cacheMissing) return false;
  if (hadCachedWalletData) return true;
  return Number.isFinite(walletHeight) && walletHeight > 0;
}

export function shouldReportMissingNativeWalletState({
  hadCachedWalletData,
  cachedSpentKeyImageCount,
  nativeTransferCount,
  nativeBalanceEmpty,
  walletHeight,
  forceCleanRestoreScan = false,
  cacheMissingRequiresFullScan = false,
}: {
  hadCachedWalletData: boolean;
  cachedSpentKeyImageCount: number;
  nativeTransferCount: number;
  nativeBalanceEmpty: boolean;
  walletHeight: number;
  forceCleanRestoreScan?: boolean;
  cacheMissingRequiresFullScan?: boolean;
}): boolean {
  // This is a diagnostic signal, not permission to destroy durable state or
  // start a height-zero scan. Cache import and the native state mirror can
  // settle independently on Android; field telemetry proved that treating this
  // momentary mismatch as corruption forced balanced wallets into rescan loops.
  const hasExpectedNativeState =
    hadCachedWalletData ||
    (Number.isFinite(cachedSpentKeyImageCount) && cachedSpentKeyImageCount > 0);

  return (
    hasExpectedNativeState &&
    Number.isFinite(walletHeight) &&
    walletHeight > 0 &&
    !forceCleanRestoreScan &&
    !cacheMissingRequiresFullScan &&
    nativeTransferCount === 0 &&
    nativeBalanceEmpty
  );
}

export function shouldAutoStartRequiredFullRescan({
  cacheMissingRequiresFullScan,
}: {
  cacheMissingRequiresFullScan: boolean;
}): boolean {
  // Automatic recovery is safe only when there is no durable wallet cache to
  // preserve. Native snapshot diagnostics and partial-history warnings require
  // an explicit user decision; they must never turn into a mobile auto-rescan.
  return cacheMissingRequiresFullScan;
}

export function resolveUnlockScheduledScanFromHeight({
  preferredScanStartHeight,
  finalRestoreHeight,
  importedCache,
}: {
  preferredScanStartHeight?: number;
  finalRestoreHeight: number;
  importedCache: boolean;
}): { fromHeight?: number; source: UnlockScheduledScanFromHeightSource } {
  if (preferredScanStartHeight === 0) {
    return { fromHeight: 0, source: 'preferred-full-rescan' };
  }

  if (importedCache) {
    const normalizedHeight = Number.isFinite(finalRestoreHeight)
      ? Math.max(0, Math.floor(finalRestoreHeight))
      : 0;
    return { fromHeight: normalizedHeight, source: 'wallet-cache-height' };
  }

  return { fromHeight: undefined, source: 'auto-incremental' };
}

function mergeScanReasons(existingReason: string, incomingReason: string): string {
  if (!existingReason) return incomingReason;
  if (!incomingReason || existingReason === incomingReason) return existingReason;
  const parts = existingReason.split('+');
  if (parts.includes(incomingReason)) return existingReason;
  return [...parts, incomingReason].slice(-4).join('+');
}

export function coalesceScanTriggerRequest(
  existing: ScanTriggerRequest | undefined,
  incoming: ScanTriggerRequest
): ScanTriggerRequest {
  if (!existing) {
    return { ...incoming };
  }

  const existingFrom = existing.fromHeight;
  const incomingFrom = incoming.fromHeight;
  const fromHeight =
    existingFrom === undefined
      ? incomingFrom
      : incomingFrom === undefined
        ? existingFrom
        : Math.min(existingFrom, incomingFrom);
  const restoreRequested =
    existing.sessionType === 'restore-full-rescan' ||
    incoming.sessionType === 'restore-full-rescan' ||
    fromHeight === 0;

  return {
    fromHeight,
    reason: mergeScanReasons(existing.reason, incoming.reason),
    sessionType: restoreRequested ? 'restore-full-rescan' : 'background',
    sessionId: incoming.sessionId || existing.sessionId,
  };
}

export function computeIncrementalScanStartHeight(
  walletHeight: number,
  chunkSize: number,
  overlapChunks: number = DEFAULT_INCREMENTAL_OVERLAP_CHUNKS
): number {
  const chunkAlignedHeight = Math.floor(walletHeight / chunkSize) * chunkSize;
  return Math.max(0, chunkAlignedHeight - (overlapChunks * chunkSize));
}

function normalizeHeight(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function resolveIncrementalScanPlan({
  walletHeight,
  networkHeight,
  chunkSize,
  overlapChunks = DEFAULT_INCREMENTAL_OVERLAP_CHUNKS,
  preferTail = false,
  tailOverlapBlocks = DEFAULT_TAIL_SCAN_OVERLAP_BLOCKS,
  maxTailBlocks = DEFAULT_TAIL_SCAN_MAX_BLOCKS,
}: {
  walletHeight: number;
  networkHeight: number;
  chunkSize: number;
  overlapChunks?: number;
  preferTail?: boolean;
  tailOverlapBlocks?: number;
  maxTailBlocks?: number;
}): {
  startHeight: number;
  profile: IncrementalScanProfile;
  behindBlocks: number;
} {
  const wallet = normalizeHeight(walletHeight);
  const network = normalizeHeight(networkHeight);
  const behindBlocks = Math.max(0, network - wallet);
  const maxTail = Math.max(0, Math.floor(maxTailBlocks));
  const tailOverlap = Math.max(0, Math.floor(tailOverlapBlocks));

  if (preferTail && wallet > 0 && behindBlocks > 0 && behindBlocks <= maxTail) {
    return {
      startHeight: Math.max(0, wallet - tailOverlap),
      profile: 'tail',
      behindBlocks,
    };
  }

  return {
    startHeight: computeIncrementalScanStartHeight(wallet, chunkSize, overlapChunks),
    profile: 'overlap',
    behindBlocks,
  };
}

export function resolveScanResumeHeight({
  fromHeight,
  nativeWalletHeight,
  storedWalletHeight,
  snapshotHeight,
  networkHeight,
}: {
  fromHeight?: number;
  nativeWalletHeight: number;
  storedWalletHeight?: number | null;
  snapshotHeight?: number | null;
  networkHeight: number;
}): number {
  if (fromHeight !== undefined) {
    return Math.max(0, fromHeight);
  }

  let resolvedHeight = Math.max(0, nativeWalletHeight || 0);
  const persistedHeights = [storedWalletHeight, snapshotHeight];

  for (const persistedHeight of persistedHeights) {
    if (
      typeof persistedHeight === 'number' &&
      Number.isFinite(persistedHeight) &&
      persistedHeight > resolvedHeight &&
      persistedHeight <= networkHeight
    ) {
      resolvedHeight = persistedHeight;
    }
  }

  return resolvedHeight;
}

export function shouldUseNarrowPhase3IncrementalWindow(
  scanStartHeight: number,
  scanEndHeight: number,
  recoveryAction: RecoveryAction = 'continue'
): boolean {
  const scanRange = Math.max(0, scanEndHeight - scanStartHeight);
  return recoveryAction === 'continue' && scanRange <= 100;
}

export function shouldRunCompletedChunkGapCheck({
  scanProfile,
  timeSinceLastScan,
  hasCompletedChunks,
}: {
  scanProfile: IncrementalScanProfile;
  timeSinceLastScan: number;
  hasCompletedChunks: boolean;
}): boolean {
  return scanProfile !== 'tail' && timeSinceLastScan > 0 && hasCompletedChunks;
}

export function shouldSchedulePostScanFollowup({
  scannedToHeight,
  latestHeight,
  tipGraceBlocks,
}: {
  scannedToHeight: number;
  latestHeight: number;
  tipGraceBlocks: number;
}): boolean {
  const scanned = Number.isFinite(scannedToHeight) ? Math.max(0, Math.floor(scannedToHeight)) : 0;
  const latest = Number.isFinite(latestHeight) ? Math.max(0, Math.floor(latestHeight)) : 0;
  const grace = Number.isFinite(tipGraceBlocks) ? Math.max(0, Math.floor(tipGraceBlocks)) : 0;
  return latest - scanned > grace;
}

export type ScanWorkerPolicyInput = {
  userAgent: string;
  hardwareConcurrency?: number | null;
  deviceMemory?: number | null;
  isIncremental: boolean;
  maxWorkerCount: number;
};

export type ScanWorkerPolicy = {
  initialWorkerCount: number;
  startupRampWorkerCount: number;
  androidParallelStartup: boolean;
  hardwareConcurrency: number;
  deviceMemory?: number;
};

function normalizePositiveInteger(value: number | null | undefined, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return Math.max(1, Math.floor(numeric));
}

function normalizePositiveNumber(value: number | null | undefined): number | undefined {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : undefined;
}

export function resolveScanWorkerPolicy({
  userAgent,
  hardwareConcurrency,
  deviceMemory,
  isIncremental,
  maxWorkerCount,
}: ScanWorkerPolicyInput): ScanWorkerPolicy {
  const ua = userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const maxWorkers = normalizePositiveInteger(maxWorkerCount, 1);
  const cores = normalizePositiveInteger(hardwareConcurrency, 4);
  const memoryGb = normalizePositiveNumber(deviceMemory);

  const androidParallelStartup =
    isAndroid &&
    !isIncremental &&
    maxWorkers >= 2 &&
    cores >= 4 &&
    (memoryGb === undefined || memoryGb >= 4);

  const androidInitialWorkerCount = androidParallelStartup ? 2 : 1;
  const initialWorkerCount = isIncremental
    ? Math.max(1, Math.min(maxWorkers, isAndroid ? 1 : 2))
    : Math.max(1, Math.min(maxWorkers, isAndroid ? androidInitialWorkerCount : 2));

  const androidRampTarget = androidParallelStartup
    ? Math.min(maxWorkers, cores >= 6 && (memoryGb === undefined || memoryGb >= 6) ? 3 : 2)
    : initialWorkerCount;

  const startupRampWorkerCount = isIncremental
    ? initialWorkerCount
    : Math.max(initialWorkerCount, Math.min(maxWorkers, isAndroid ? androidRampTarget : 3));

  return {
    initialWorkerCount,
    startupRampWorkerCount,
    androidParallelStartup,
    hardwareConcurrency: cores,
    ...(memoryGb !== undefined ? { deviceMemory: memoryGb } : {}),
  };
}

/** Explicit native-height catch-ups are incremental too; restores/recovery retain full semantics. */
export function isIncrementalScanRequest({
  fromHeight, walletHeight, nativeWalletHeight, sessionType, forceCleanRestoreScan,
}: {
  fromHeight?: number;
  walletHeight: number;
  nativeWalletHeight: number;
  sessionType?: ScanTriggerSessionType;
  forceCleanRestoreScan: boolean;
}): boolean {
  if (forceCleanRestoreScan || walletHeight <= 0 || sessionType === 'restore-full-rescan') return false;
  return fromHeight === undefined || (
    sessionType === 'background' && fromHeight > 0 && fromHeight === nativeWalletHeight
  );
}

// The server's X-Spent-Indexed-Through / indexed_through is the last block INDEX it has
// indexed (inclusive). Wallet heights count blocks (next block to scan), so coverage in
// wallet-height units is index + 1. Null when the server did not report one.
export function spentIndexCoverageHeight(indexedThrough: number | null | undefined): number | null {
  if (indexedThrough === null || indexedThrough === undefined || !Number.isFinite(indexedThrough)) return null;
  return indexedThrough + 1;
}

// A scan the server clamped to its proven coverage leaves the wallet behind the daemon tip, so
// every automatic trigger (block stream, watchdog, stall recovery, post-scan follow-up) saw it
// as behind and started another scan at once. While coverage stays stuck (chunk 575000,
// 2026-09-16..20) that loop ran every ~2s: it flooded telemetry into 429s and kept the scan
// flag set so the wallet could never persist. Background catch-ups from the same clamped
// height back off instead; any clamp at a new height, or an unclamped scan, clears it.
export interface CoverageStall {
  provenHeight: number;
  consecutive: number;
  retryAtMs: number;
}

const COVERAGE_STALL_BASE_MS = 15_000;
const COVERAGE_STALL_MAX_MS = 5 * 60_000;

export function nextCoverageStall(
  previous: CoverageStall | null,
  clampedToHeight: number | null,
  nowMs: number
): CoverageStall | null {
  if (clampedToHeight === null) return null;
  const consecutive = previous && previous.provenHeight === clampedToHeight ? previous.consecutive + 1 : 1;
  const delayMs = Math.min(COVERAGE_STALL_MAX_MS, COVERAGE_STALL_BASE_MS * 2 ** (consecutive - 1));
  return { provenHeight: clampedToHeight, consecutive, retryAtMs: nowMs + delayMs };
}

export function isCoverageStallBackingOff(
  stall: CoverageStall | null,
  nativeWalletHeight: number,
  nowMs: number
): boolean {
  return !!stall && nativeWalletHeight <= stall.provenHeight && nowMs < stall.retryAtMs;
}

export interface PendingBroadcastSpentRecord {
  txHash?: string;
  status?: string;
  timestamp?: number;
  address?: string;
  spentKeyImages?: string[];
}

export const OPTIMISTIC_SPENT_PROPAGATION_GRACE_MS = 2 * 60 * 1000;
export const OPTIMISTIC_SPENT_MEMPOOL_UNAVAILABLE_GRACE_MS = 15 * 60 * 1000;

/**
 * Filter optimistic spent key images that are safe for the reverse-audit to release.
 * Key images belonging to a locally broadcast transaction that is still in the daemon
 * mempool (or within a short propagation grace window) must NOT be released, even if
 * the confirmed on-chain spent index does not include them yet.
 */
export function filterReleasableOptimisticKeyImages(params: {
  candidateKeyImages: string[];
  pendingTransactions: PendingBroadcastSpentRecord[];
  walletAddress?: string | null;
  mempoolTxHashes: ReadonlySet<string> | null;
  nowMs?: number;
  propagationGraceMs?: number;
  mempoolUnavailableGraceMs?: number;
}): { releasable: string[]; protectedByMempool: string[]; protectedByGrace: string[] } {
  const nowMs = params.nowMs ?? Date.now();
  const propagationGraceMs = params.propagationGraceMs ?? OPTIMISTIC_SPENT_PROPAGATION_GRACE_MS;
  const mempoolUnavailableGraceMs = params.mempoolUnavailableGraceMs ?? OPTIMISTIC_SPENT_MEMPOOL_UNAVAILABLE_GRACE_MS;
  const normalizedWalletAddress = (params.walletAddress || "").trim();

  const kiToBroadcasts = new Map<string, Array<{ txHash: string; timestamp: number }>>();
  for (const tx of params.pendingTransactions || []) {
    if (!tx || tx.status !== "broadcast") continue;
    const txAddr = (tx.address || "").trim();
    if (normalizedWalletAddress && txAddr && txAddr !== normalizedWalletAddress) continue;
    const txHash = String(tx.txHash || "").trim().toLowerCase();
    const timestamp = Number(tx.timestamp) || 0;
    const kis = Array.isArray(tx.spentKeyImages) ? tx.spentKeyImages : [];
    for (const rawKi of kis) {
      const ki = String(rawKi || "").trim().toLowerCase();
      if (ki.length !== 64) continue;
      let list = kiToBroadcasts.get(ki);
      if (!list) {
        list = [];
        kiToBroadcasts.set(ki, list);
      }
      list.push({ txHash, timestamp });
    }
  }

  const releasable: string[] = [];
  const protectedByMempool: string[] = [];
  const protectedByGrace: string[] = [];

  for (const rawKi of params.candidateKeyImages || []) {
    const ki = String(rawKi || "").trim().toLowerCase();
    if (ki.length !== 64) continue;
    const matches = kiToBroadcasts.get(ki);
    if (!matches || matches.length === 0) {
      releasable.push(ki);
      continue;
    }

    let inMempool = false;
    let inGrace = false;
    for (const entry of matches) {
      if (params.mempoolTxHashes !== null && entry.txHash && params.mempoolTxHashes.has(entry.txHash)) {
        inMempool = true;
        break;
      }
      const ageMs = entry.timestamp > 0 ? Math.max(0, nowMs - entry.timestamp) : Number.POSITIVE_INFINITY;
      if (ageMs < propagationGraceMs) {
        inGrace = true;
      } else if (params.mempoolTxHashes === null && ageMs < mempoolUnavailableGraceMs) {
        inGrace = true;
      }
    }

    if (inMempool) {
      protectedByMempool.push(ki);
    } else if (inGrace) {
      protectedByGrace.push(ki);
    } else {
      releasable.push(ki);
    }
  }

  return { releasable, protectedByMempool, protectedByGrace };
}
