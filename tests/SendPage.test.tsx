import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SendPage from '../components/SendPage';

const mockGetTokens = vi.fn();
const mockGetAssetBalance = vi.fn();
const mockGetExactAssetBalance = vi.fn();
const mockUseWallet = vi.fn();

vi.mock('../services/WalletContext', () => ({
  useWallet: () => mockUseWallet(),
}));

vi.mock('../services/WalletService', () => ({
  walletService: {
    getTokens: (...args: unknown[]) => mockGetTokens(...args),
    getAssetBalance: (...args: unknown[]) => mockGetAssetBalance(...args),
    getExactAssetBalance: (...args: unknown[]) => mockGetExactAssetBalance(...args),
    getAssetBalanceAtomic: () => ({ balanceAtomic: '0', unlockedBalanceAtomic: '0' }),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown) => {
      if (typeof fallback === 'string') return fallback;
      if (fallback && typeof fallback === 'object' && 'defaultValue' in (fallback as Record<string, unknown>)) {
        return String((fallback as Record<string, unknown>).defaultValue);
      }
      if (key === 'common.sal') return 'SAL';
      return key;
    },
    i18n: { language: 'en' },
  }),
}));

describe('SendPage asset gating', () => {
  beforeEach(() => {
    mockGetTokens.mockReset().mockResolvedValue(['salABCD']);
    mockGetAssetBalance.mockReset().mockReturnValue({
      balance: 0,
      unlockedBalance: 0,
      balanceSAL: 0,
      unlockedBalanceSAL: 0,
    });
    mockGetExactAssetBalance.mockReset().mockReturnValue({
      balance: 500000000,
      unlockedBalance: 200000000,
      balanceSAL: 5,
      unlockedBalanceSAL: 2,
    });
    mockUseWallet.mockReset().mockReturnValue({
      validateAddress: vi.fn().mockResolvedValue(false),
      estimateFee: vi.fn().mockResolvedValue(0.0001),
      sendTransaction: vi.fn(),
      sendTransactionWithDetails: vi.fn(),
      sendTransactionWithDetailsAtomic: vi.fn(),
      refreshData: vi.fn(),
      sweepAllTransaction: vi.fn(),
      addContact: vi.fn(),
      updateContact: vi.fn(),
      removeContact: vi.fn(),
      balance: {
        balance: 500000000,
        unlockedBalance: 200000000,
        balanceSAL: 5,
        unlockedBalanceSAL: 2,
      },
      address: 'SalvMockAddress',
      contacts: [],
      transactions: [],
      subaddresses: [],
      updateContactUsage: vi.fn(),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('keeps asset send hidden on mainnet', () => {
    render(<SendPage enableAssetSend={false} />);

    expect(screen.queryByText('Asset Type')).toBeNull();
    expect(screen.getAllByText('SAL').length).toBeGreaterThan(0);
    expect(mockGetTokens).not.toHaveBeenCalled();
  });

  it('shows the asset selector only when explicitly enabled', async () => {
    render(<SendPage enableAssetSend />);

    expect(await screen.findByText('Asset Type')).not.toBeNull();
    await waitFor(() => expect(mockGetTokens).toHaveBeenCalledWith(''));
  });

  it('clears a previous payee instead of silently paying a retired invoice', async () => {
    mockUseWallet().validateAddress.mockResolvedValue(true);
    render(<SendPage />);
    const input = screen.getByPlaceholderText('SC1...');
    const button = screen.getByRole('button', { name: 'send.sendAssets' });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'SC1previous' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1' } });
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    fireEvent.change(input, {
      target: { value: 'salvium:SC1shop?tx_amount=1&tx_callback=https%3A%2F%2Fshop.example' },
    });
    expect(input).toHaveProperty('value', '');
    expect(button).toHaveProperty('disabled', true);
    expect(screen.getByText(/Payment requests are no longer supported/)).toBeTruthy();
    expect(screen.queryByText('Asset Type')).toBeNull();
    expect(mockUseWallet().sendTransactionWithDetailsAtomic).not.toHaveBeenCalled();
  });

  it('sends an exact amount from an address-only URI without requesting a proof', async () => {
    const wallet = mockUseWallet();
    wallet.validateAddress.mockResolvedValue(true);
    wallet.sendTransactionWithDetailsAtomic.mockResolvedValue({ txHash: 'b'.repeat(64) });
    render(<SendPage />);
    fireEvent.change(screen.getByPlaceholderText('SC1...'), { target: { value: 'salvium:SC1recipient' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1.25000001' } });
    const button = screen.getByRole('button', { name: 'send.sendAssets' });
    await waitFor(() => expect(button).toHaveProperty('disabled', false));
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'send.confirmSendButton' }));
    await waitFor(() => expect(wallet.sendTransactionWithDetailsAtomic).toHaveBeenCalledWith(
      'SC1recipient', '125000001', '', false, undefined
    ));
  });
});
