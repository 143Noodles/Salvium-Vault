import React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ReceivePage from '../components/ReceivePage';

const mockUseWallet = vi.fn();

vi.mock('../services/WalletContext', () => ({
  useWallet: () => mockUseWallet(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown) => {
      if (typeof fallback === 'string') return fallback;
      if (fallback && typeof fallback === 'object' && 'defaultValue' in (fallback as Record<string, unknown>)) {
        return String((fallback as Record<string, unknown>).defaultValue);
      }
      const labels: Record<string, string> = {
        'common.copy': 'Copy',
        'common.copied': 'Copied',
        'common.done': 'Done',
        'common.cancel': 'Cancel',
        'receive.copyAddress': 'Copy Address',
        'receive.primaryAddress': 'Primary Address',
        'receive.subaddresses': 'Subaddresses',
        'receive.searchSubaddresses': 'Search subaddresses',
        'receive.manageSubaddresses': 'Manage Subaddresses',
        'receive.noSubaddresses': 'No subaddresses',
        'receive.addNewSubaddress': 'Add New Subaddress',
        'receive.label': 'Label',
        'receive.labelPlaceholder': 'Savings',
        'receive.addSubaddress': 'Add Subaddress',
        'receive.creating': 'Creating',
      };
      return labels[key] || key;
    },
  }),
}));

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) => <div data-testid="qr-code">{value}</div>,
}));

describe('ReceivePage', () => {
  beforeEach(() => {
    localStorage.clear();
    mockUseWallet.mockReturnValue({
      address: 'SC1primaryaddress',
      balance: { balanceSAL: 0 },
      subaddresses: [],
      createSubaddress: vi.fn(),
    });
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('keeps normal receiving and offers a local export only for wallets with old invoices', async () => {
    const { unmount } = render(<ReceivePage />);
    expect(await screen.findByText('Copy Address')).toBeTruthy();
    expect(screen.queryByText('SalPay')).toBeNull();
    expect(screen.queryByText('Export old invoices')).toBeNull();
    unmount();
    const key = 'salvium.salpay.invoices.v1:SC1primaryaddress';
    const raw = JSON.stringify({ version: 1, invoices: [{
      id: 'sp_invoice_1', status: 'pending', address: 'SC1sub', amount: '1.25',
      watchToken: 'saved-watch-token',
    }] });
    localStorage.setItem(key, raw);
    render(<ReceivePage />);
    expect(await screen.findByText('Export old invoices')).toBeTruthy();
    expect(localStorage.getItem(key)).toBe(raw);
    expect(fetch).not.toHaveBeenCalled();
    expect(mockUseWallet().createSubaddress).not.toHaveBeenCalled();
  });
});
