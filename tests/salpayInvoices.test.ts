import { describe, expect, it } from 'vitest';
import {
  exportSalPayInvoicesCsv,
  getSalPayInvoiceStorageKey,
  loadSalPayInvoices,
} from '../utils/salpayInvoices';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const address = 'SC1abc123';

describe('browser-side SalPay invoice storage', () => {
  it('reads legacy subaddresses without rewriting records or exporting payment links', () => {
    const storage = new MemoryStorage();
    const plainAddress = 'SC1plainSubaddress123';
    const legacyAddress = JSON.stringify({ address: plainAddress, address_index: 12 });
    storage.setItem(getSalPayInvoiceStorageKey(address), JSON.stringify({
      version: 1,
      invoices: [{
        id: 'sp_legacy_json_address',
        status: 'pending',
        address: legacyAddress,
        amountAtomic: '500000000',
        asset: 'SAL1',
        order: 'Test-01',
        uri: `salvium:${encodeURIComponent(legacyAddress)}?tx_amount=5&tx_order=Test-01`,
        callbackUrl: 'https://vault.example/api/salpay/orders/sp_legacy_json_address/callback',
        createdAt: '2026-05-01T12:00:00.000Z',
        updatedAt: '2026-05-01T12:00:00.000Z',
      }],
    }));

    const invoice = loadSalPayInvoices(address, { storage })[0];

    expect(invoice.address).toBe(plainAddress);
    expect(exportSalPayInvoicesCsv([invoice])).not.toMatch(/salvium:|callback/);
    expect(JSON.parse(storage.getItem(getSalPayInvoiceStorageKey(address))!).invoices[0].address).toBe(legacyAddress);
    expect(loadSalPayInvoices('SC1different', { storage })).toEqual([]);
  });

  it('exports CSV with escaped invoice fields', () => {
    const csv = exportSalPayInvoicesCsv([
      {
        id: 'sp_invoice_1',
        status: 'paid',
        address,
        amount: '1.25',
        amountAtomic: '125000000',
        asset: 'SAL1',
        order: 'INV,42',
        description: 'Coffee "large"',
        txid: 'b'.repeat(64),
        receivedAtomic: '125000000',
        confirmations: 2,
        inPool: false,
        createdAt: '2026-05-01T12:00:00.000Z',
        updatedAt: '2026-05-01T12:03:00.000Z',
        paidAt: '2026-05-01T12:03:00.000Z',
      },
    ]);

    expect(csv.split('\r\n')[0]).toContain('id,status,order,description,address');
    expect(csv).toContain('"INV,42"');
    expect(csv).toContain('"Coffee ""large"""');
    expect(csv).toContain('false');
  });
});
