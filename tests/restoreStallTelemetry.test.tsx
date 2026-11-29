import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import LoadingScreen from '../components/LoadingScreen';
import { reportClientEvent } from '../utils/clientTelemetry';

vi.mock('../utils/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));
vi.mock('../services/WalletContext', () => ({
  useWallet: () => ({
    isScanning: true, isInitialized: true, initLog: [], lastSuccessfulScanAt: 0,
    scanSession: { id: 'restore', type: 'restore-full-rescan', status: 'active' },
    scanHealth: {}, syncStatus: { isSyncing: true, walletHeight: 1, daemonHeight: 600000, progress: 0 },
    getWasmStatus: () => ({ isReady: true, hasWallet: true }),
  }),
}));

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('reports a real foreground stall after resuming a long-hidden restore', () => {
  vi.useFakeTimers();
  let visible = true;
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible ? 'visible' : 'hidden');
  const view = render(<LoadingScreen onComplete={vi.fn()} />);
  const stalls = () => vi.mocked(reportClientEvent).mock.calls.filter(([name]) => name === 'restore.stalled');
  act(() => vi.advanceTimersByTime(30000));
  visible = false;
  document.dispatchEvent(new Event('visibilitychange'));
  act(() => vi.advanceTimersByTime(43 * 60000));
  visible = true;
  document.dispatchEvent(new Event('visibilitychange'));
  act(() => vi.advanceTimersByTime(15000));
  expect(stalls()).toHaveLength(0);
  act(() => vi.advanceTimersByTime(15000));
  expect(stalls()).toHaveLength(1);
  expect(stalls()[0][1]?.context?.thresholdMs).toBe(60000);
  view.unmount();
});
