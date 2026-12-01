import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWalletPreparationJson } from '../utils/walletPreparationRead';

function startStalledBody() {
  let active!: AbortSignal;
  let started!: () => void;
  const bodyStarted = new Promise<void>(resolve => { started = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    active = init.signal!;
    return new Response(new ReadableStream({
      start(controller) {
        active.addEventListener('abort', () => controller.error(new Error('Read aborted')));
        controller.enqueue(new TextEncoder().encode('{"outs":'));
        started();
      },
    }));
  }));
  const request = readWalletPreparationJson('/api/wallet/get_random_outs', { method: 'POST' }, Date.now() + 3000);
  return { request, bodyStarted, isAborted: () => active.aborted };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('transaction preparation network interruptions', () => {
  it('enforces the remaining budget after headers have arrived', async () => {
    vi.useFakeTimers();
    const read = startStalledBody();
    const rejected = expect(read.request).rejects.toThrow(/timed out/i);
    await read.bodyStarted;
    await vi.advanceTimersByTimeAsync(3000);
    await rejected;
    expect(read.isAborted()).toBe(true);
  });

  it('releases an interrupted lookup when the wallet goes into the background', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const read = startStalledBody();
    await read.bodyStarted;
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await expect(read.request).rejects.toThrow(/interrupted/i);
    expect(read.isAborted()).toBe(true);
  });
});
