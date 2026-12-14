import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  WASM_CACHE_VERSION,
  getWasmAssetVersionFromInfo,
  getWasmVariantAssetFilenames,
  selectPreferredWasmVariant,
  supportsCanonicalWasmFeatures,
} from '../utils/wasmVersion';
import { SUBADDRESS_OWNERSHIP_CACHE_VERSION } from '../services/CSPScanService';

const readRepoFile = (relativePath: string): string =>
  readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');

const sha256 = (relativePath: string): string =>
  createHash('sha256').update(readFileSync(path.resolve(process.cwd(), relativePath))).digest('hex');

describe('WASM feature routing', () => {
  it('selects SIMD only when the combined SIMD and bulk-memory probe validates', () => {
    const supported = { validate: vi.fn(() => true) } as unknown as Pick<typeof WebAssembly, 'validate'>;
    const unsupported = { validate: vi.fn(() => false) } as unknown as Pick<typeof WebAssembly, 'validate'>;
    const broken = { validate: vi.fn(() => { throw new Error('old engine'); }) } as unknown as Pick<typeof WebAssembly, 'validate'>;

    expect(supportsCanonicalWasmFeatures(supported)).toBe(true);
    expect(selectPreferredWasmVariant(supported)).toBe('simd');
    expect(selectPreferredWasmVariant(unsupported)).toBe('baseline');
    expect(selectPreferredWasmVariant(broken)).toBe('baseline');

    const probe = (globalThis as any).SalviumWasmFeatures.getRequiredFeatureProbe();
    expect(probe).toBeInstanceOf(Uint8Array);
    expect(probe).toHaveLength(57);
    expect(supported.validate).toHaveBeenCalledWith(expect.any(Uint8Array));
  });

  it('maps each variant to an explicit matched glue/WASM pair', () => {
    expect(getWasmVariantAssetFilenames('simd')).toEqual({
      glue: 'SalviumWallet.js',
      wasm: 'SalviumWallet.wasm',
    });
    expect(getWasmVariantAssetFilenames('baseline')).toEqual({
      glue: 'SalviumWalletBaseline.js',
      wasm: 'SalviumWalletBaseline.wasm',
    });
  });

  it('includes baseline descriptors in synthesized legacy manifest versions', () => {
    const version = getWasmAssetVersionFromInfo({
      js: { filename: 'SalviumWallet.js', etag: 'simd-js' },
      wasm: { filename: 'SalviumWallet.wasm', etag: 'simd-wasm' },
      baselineJs: { filename: 'SalviumWalletBaseline.js', etag: 'base-js' },
      baselineWasm: { filename: 'SalviumWalletBaseline.wasm', etag: 'base-wasm' },
    });

    expect(version).toContain('baseline-js:SalviumWalletBaseline.js:base-js');
    expect(version).toContain('baseline-wasm:SalviumWalletBaseline.wasm:base-wasm');
  });
});

describe('validated fallback artifact integration', () => {
  it('installs the atomic v1.2.0 SIMD and baseline pair', () => {
    expect(WASM_CACHE_VERSION).toBe('8.2.39-v120');
    expect(sha256('wallet/SalviumWallet.js')).toBe('64520d0d9c382106baab18123c0cf85349e8cdae9b34b2c337bf7b05be4cafeb');
    expect(sha256('wallet/SalviumWallet.wasm')).toBe('ef92a129fdf6d90d6ec2dcb9ee80f2c710b934f486a591936846416e82b9dfd8');
    expect(sha256('wallet/SalviumWalletBaseline.js')).toBe('54723df1bfa23472168699eb016e2b5cec6fc5f2b5c0346f51eab2c34904af6a');
    expect(sha256('wallet/SalviumWalletBaseline.wasm')).toBe('a1de83fd4790376df81d24d0aae3817f28cad5ca8113f1e9cdb42e356ccd912a');
  });

  it('excludes native test instrumentation from both release variants', () => {
    for (const file of ['wallet/SalviumWallet.wasm', 'wallet/SalviumWalletBaseline.wasm']) {
      expect(readFileSync(path.resolve(process.cwd(), file)).includes(Buffer.from('test_sync_lookup_equivalence'))).toBe(false);
    }
  });

  it('does not invalidate scanner-derived ownership data for an index-stable cache repair build', () => {
    expect(SUBADDRESS_OWNERSHIP_CACHE_VERSION).toBe('8.2.22-v113c-dual-wasm-20260709');
    expect(SUBADDRESS_OWNERSHIP_CACHE_VERSION).not.toBe(WASM_CACHE_VERSION);
    const scanService = readRepoFile('services/CSPScanService.ts');
    expect(scanService).toContain('wasmVersion: SUBADDRESS_OWNERSHIP_CACHE_VERSION');
    expect(scanService).toContain('cached.wasmVersion !== SUBADDRESS_OWNERSHIP_CACHE_VERSION');
  });

  it('publishes both variants through the canonical manifest and packaging surfaces', () => {
    const server = readRepoFile('server.cjs');
    const extensionBuild = readRepoFile('scripts/build-extension.mjs');
    const walletRuntimeList = readRepoFile('scripts/copy-wallet-runtime.mjs');
    const dockerfile = readRepoFile('Dockerfile');
    const clientTelemetry = readRepoFile('utils/clientTelemetry.ts');
    const desktopPackage = readRepoFile('desktop/package.json');
    const desktopPublisher = readRepoFile('desktop/scripts/publish-content.mjs');
    const scanner = readRepoFile('wallet/CSPScanner.js');
    const scannerWorkerSha = sha256('wallet/csp-scanner.worker.js');
    const serviceWorker = readRepoFile('public/sw.js');

    expect(server).toContain("getConfiguredWasmAssetInfo('SalviumWalletBaseline.wasm')");
    expect(server).toContain("getConfiguredWasmAssetInfo('SalviumWalletBaseline.js')");
    expect(server).toContain("const SALVIUM_WASM_RUNTIME_RELEASE = 'v1.2.0'");
    expect(server).toContain("const SALVIUM_WASM_RUNTIME_BUILD = '5.54.20-hf14-v120'");
    expect(server).toContain('loadedRuntimeVersion.includes(SALVIUM_WASM_RUNTIME_BUILD)');
    expect(server).toContain('hf13-v1.1.3c-asset-index-20260709');
    expect(server).toContain('responseOuts[i].output_id = lookupOutputs[i].index');
    expect(server).toContain('baseline: baselineWasmInfo && baselineJsInfo');
    expect(extensionBuild).toContain('walletRuntimeFiles');
    expect(walletRuntimeList).toContain('SalviumWalletBaseline.wasm');
    expect(walletRuntimeList).toContain('wasm-feature-detect.js');
    expect(walletRuntimeList).not.toContain('SalviumWallet.worker.js');
    expect(server).not.toContain("getConfiguredWasmAssetInfo('SalviumWallet.worker.js')");
    expect(dockerfile).toContain('test -s ./wallet/SalviumWalletBaseline.wasm');
    expect(clientTelemetry).toContain("'wasmVariant', 'fallbackAvailable'");
    expect(server).toContain("'wasmVariant', 'fallbackAvailable'");
    expect(desktopPackage).toContain('wallet/**');
    expect(desktopPublisher).toContain("'wallet'");
    expect(scanner).toContain(`static WASM_VERSION = '${WASM_CACHE_VERSION}'`);
    expect(scanner).toContain(`static WORKER_VERSION = '${scannerWorkerSha}'`);
    expect(scanner).toContain('encodeURIComponent(CSPScanner.WORKER_VERSION)');
    expect(server).toContain("'Cache-Control', 'private, no-store, no-cache, must-revalidate, proxy-revalidate'");
    expect(serviceWorker).toContain(`const WASM_VERSION = '${WASM_CACHE_VERSION}'`);
    expect(serviceWorker).toContain("const WASM_CACHE = 'salvium-wasm-v44'");
  });

  it('routes fallback state through all three worker surfaces', () => {
    const walletHost = readRepoFile('wallet/wallet-host.worker.js');
    const scanner = readRepoFile('wallet/CSPScanner.js');
    const scannerWorker = readRepoFile('wallet/csp-scanner.worker.js');
    const seedWorker = readRepoFile('wallet/seed-validator.worker.js');

    expect(walletHost).toContain("activateBaseline('canonical_compile_failed')");
    expect(walletHost).toContain('wasmVariant: activeWasmVariant');
    expect(scanner).toContain("this.wasmVariant = preferredWasmVariant()");
    expect(scannerWorker).toContain("msg.wasmVariant === 'simd' ? 'simd' : 'baseline'");
    expect(seedWorker).toContain('config.fallbackWasmUrl');
    expect(seedWorker).toContain('activeWasmVariant');
  });
});
