import { describe, expect, it } from 'vitest';
import type { Account, Category } from '@/db/types';
import { readSheet } from '@/features/bulkAdd/pasteRows';
import { missingColumns, planImport, TEMPLATE_CSV, type PlanContext } from './planImport';

const account = (id: string, name: string, currency = 'USD') => ({ id, name, currency, type: 'bank' }) as Account;
const category = (id: string, name: string, kind: 'expense' | 'income') =>
  ({ id, name, kind, parent_id: null }) as Category;
const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  accounts: [],
  categories: [],
  transactions: [],
  defaultAccount: 'Cash',
  defaultCurrency: 'USD',
  links: {},
  ...over,
});
const plan = (csv: string, over?: Partial<PlanContext>) => planImport(readSheet(csv).rows, ctx(over));

describe('planImport', () => {
  it('reads every row of the template', () => {
    const p = plan(TEMPLATE_CSV);
    expect(p.skipped).toEqual([]);
    expect(p.accounts.map((a) => [a.name, a.type])).toEqual([
      ['Bank', 'bank'],
      ['Credit card', 'credit_card'],
      ['Cash', 'cash'],
    ]);
    expect(p.transactions.map((t) => [t.kind, t.amountMinor, t.note])).toEqual([
      ['income', 320000, 'November salary'],
      ['expense', 4590, 'Milk, eggs, bread'],
    ]);
    expect(p.transfers).toEqual([{ date: '2026-11-03', from: 'Bank', to: 'Cash', amountMinor: 20000, note: 'From the ATM' }]);
  });

  it('needs only a date and an amount; minus is money out', () => {
    const p = plan('Date,Amount\n2026-11-01,-20\n2026-11-02,500');
    expect(p.accounts.map((a) => [a.name, a.currency])).toEqual([['Cash', 'USD']]);
    expect(p.transactions.map((t) => [t.kind, t.amountMinor, t.category])).toEqual([
      ['expense', 2000, null],
      ['income', 50000, null],
    ]);
  });

  it('reads money out and money in columns', () => {
    const p = plan('Date,Money out,Money in\n2026-11-01,20,\n2026-11-02,,500');
    expect(p.transactions.map((t) => [t.kind, t.amountMinor])).toEqual([['expense', 2000], ['income', 50000]]);
  });

  it('says which needed column is missing', () => {
    const check = (csv: string) => {
      const s = readSheet(csv);
      return missingColumns(s.rows, s.columns);
    };
    expect(check('Date,Note\n2026-11-01,Milk')).toContain('an Amount column');
    expect(check('Amount,Note\n20,Milk')).toContain('a Date column');
    expect(check('')).toContain('no rows');
    expect(check('Date,Amount\n2026-11-01,20')).toBeNull();
  });

  it('uses the accounts and categories already in the book', () => {
    const p = plan('Date,Amount,Account,Category\n2026-11-01,20,hdfc bank,groceries\n2026-11-01,5,Visa,Toys', {
      accounts: [account('a1', 'HDFC Bank', 'INR')],
      categories: [category('c1', 'Groceries', 'expense')],
    });
    expect(p.accounts.map((a) => [a.existingId, a.currency])).toEqual([['a1', 'INR'], [null, 'USD']]);
    expect(p.categories.map((c) => c.existingId)).toEqual(['c1', null]);
  });

  it('lets the person send an account\u2019s rows elsewhere, or to a new one', () => {
    const accounts = [account('a1', 'HDFC Bank'), account('a2', 'Visa')];
    const csv = 'Date,Amount,Account\n2026-11-01,20,HDFC\n2026-11-01,5,Visa';
    const p = plan(csv, { accounts, links: { HDFC: 'a1', Visa: null } });
    expect(p.accounts.map((a) => a.existingId)).toEqual(['a1', null]);
  });

  it('leaves out what\u2019s already in the book, one for one', () => {
    const p = plan('Date,Amount,Account\n2026-11-01,3,Cash\n2026-11-01,3,Cash\n2026-11-02,3,Cash', {
      accounts: [account('a1', 'Cash')],
      transactions: [{ id: 't', account_id: 'a1', occurred_on: '2026-11-01', amount_minor: -300 }],
    });
    expect(p.alreadyIn).toBe(1);
    expect(p.transactions.map((t) => t.date)).toEqual(['2026-11-01', '2026-11-02']);
  });

  it('pairs the two rows of a transfer, as Copper\u2019s own export writes them', () => {
    const csv = [
      'Date,Account,Category,Type,Amount,Currency,Note,Tags',
      '2026-11-03,Bank,,transfer,-200,USD,ATM,',
      '2026-11-03,Cash,,transfer,200,USD,ATM,',
      '2026-11-04,Cash,Food,expense,-5,USD,,',
      '2026-11-05,Cash,,transfer,70,USD,,',
    ].join('\n');
    const p = plan(csv);
    expect(p.transfers).toEqual([{ date: '2026-11-03', from: 'Bank', to: 'Cash', amountMinor: 20000, note: 'ATM' }]);
    // One with no other side went to, or came from, someone else.
    expect(p.transactions.map((t) => [t.kind, t.amountMinor])).toEqual([['expense', 500], ['income', 7000]]);
    expect(p.skipped).toEqual([]);
  });

  it('leaves out rows it can\u2019t use, and says why', () => {
    const p = plan(
      [
        'Date,Amount,Type,Account,To account,Currency',
        'soon,20,expense,Cash,,USD',
        '2026-11-01,,expense,Cash,,USD',
        '2026-11-01,20,expense,Cash,,EUR',
        '2026-11-01,20,transfer,Cash,Cash,USD',
        '2026-11-01,20,transfer,Cash,Dubai,USD',
      ].join('\n'),
      { accounts: [account('d', 'Dubai', 'AED')] },
    );
    expect(p.transactions).toEqual([]);
    expect(p.transfers).toEqual([]);
    expect(p.skipped.map((s) => s.reason)).toEqual([
      'no date Copper can read',
      'no amount',
      'Cash is in USD, not EUR',
      'a transfer needs two different accounts',
      'a transfer between two currencies: add it in Copper, with both amounts',
    ]);
  });

  it('says when dates could be read either way round', () => {
    expect(readSheet('Date,Amount\n03/04/2026,20').ambiguous).toBe(true);
    expect(readSheet('Date,Amount\n03/04/2026,20\n13/04/2026,20').ambiguous).toBe(false);
    expect(readSheet('Date,Amount\n2026-04-03,20').ambiguous).toBe(false);
    expect(readSheet('Date,Amount\n03/04/2026,20', 'mdy').rows[0].date).toBe('2026-03-04');
  });

  it('keeps two same-sized transfers on one day apart, and says when currencies differ', () => {
    const p = plan(
      [
        'Date,Account,Type,Amount,Currency',
        '2026-11-03,Bank,transfer,-50,USD',
        '2026-11-03,Bank,transfer,-50,USD',
        '2026-11-03,Cash,transfer,50,USD',
        '2026-11-03,Savings,transfer,50,USD',
        '2026-11-04,Bank,transfer,-10,USD',
        '2026-11-04,Dubai,transfer,36.70,AED',
      ].join('\n'),
    );
    expect(p.transfers.map((t) => [t.from, t.to])).toEqual([['Bank', 'Cash'], ['Bank', 'Savings']]);
    expect(p.skipped.map((s) => s.reason)).toEqual(Array(2).fill('a transfer between two currencies: add it in Copper, with both amounts'));
    expect(p.transactions).toEqual([]);
  });

  it('a new To account is in the transfer\u2019s currency, not the book\u2019s', () => {
    const p = plan(TEMPLATE_CSV, { defaultCurrency: 'INR' });
    expect(p.skipped).toEqual([]);
    expect(p.accounts.map((a) => a.currency)).toEqual(['USD', 'USD', 'USD']);
    expect(p.transfers).toHaveLength(1);
  });

  it('two names sent to one account don\u2019t make a transfer to itself', () => {
    const p = plan('Date,Account,Type,Amount\n2026-11-03,A,transfer,-50\n2026-11-03,B,transfer,50', {
      accounts: [account('a1', 'Bank')],
      links: { A: 'a1', B: 'a1' },
    });
    expect(p.transfers).toEqual([]);
  });

  it('uses an archived account or category rather than making another', () => {
    const p = plan('Date,Amount,Account,Category\n2026-11-01,20,Old card,Toys', {
      accounts: [{ ...account('old', 'Old card'), archived_at: '2026-12-01' } as Account],
      categories: [{ ...category('toys', 'Toys', 'expense'), archived_at: '2026-12-01' } as Category],
      transactions: [{ id: 't', account_id: 'old', occurred_on: '2026-10-01', amount_minor: -2000 }],
    });
    expect([p.accounts[0].existingId, p.categories[0].existingId]).toEqual(['old', 'toys']);
  });

  it('sets aside rows a few days from the same entry, unless asked for', () => {
    const over = {
      accounts: [account('a1', 'Card')],
      transactions: [{ id: 't', account_id: 'a1', occurred_on: '2026-11-03', amount_minor: -450 }],
    };
    const csv = 'Date,Amount,Account\n2026-11-05,4.50,Card\n2026-11-20,4.50,Card';
    expect(plan(csv, over)).toMatchObject({ near: [{ date: '2026-11-05', bookDate: '2026-11-03' }], transactions: [{ date: '2026-11-20' }] });
    expect(plan(csv, { ...over, includeNear: true }).transactions).toHaveLength(2);
  });

  it('reads card files: a payment with a plus is money in, and the whole file can be turned round', () => {
    const signed = plan('Date,Type,Amount\n2026-11-01,Sale,-20\n2026-11-02,Payment,500');
    expect(signed.transactions.map((t) => t.kind)).toEqual(['expense', 'income']);
    const reversed = plan('Date,Amount\n2026-11-01,20\n2026-11-02,-500', { flip: true });
    expect(reversed.transactions.map((t) => t.kind)).toEqual(['expense', 'income']);
  });

  it('reads a debit and credit file that fills the other column with 0.00', () => {
    const p = plan('Date,Debit,Credit\n2026-11-01,0.00,500.00\n2026-11-02,20.00,0.00');
    expect(p.transactions.map((t) => [t.kind, t.amountMinor])).toEqual([['income', 50000], ['expense', 2000]]);
  });

  it('counts entries older than the day an account\u2019s balance starts from', () => {
    const p = plan('Date,Amount,Account\n2026-11-01,20,Cash\n2026-12-01,20,Cash', {
      accounts: [{ ...account('a1', 'Cash'), starts_on: '2026-11-15' } as Account],
    });
    expect(p.beforeStart).toEqual([{ name: 'Cash', startsOn: '2026-11-15', rows: 1 }]);
  });

  it('asks about a transfer whose receiving side is already in', () => {
    const over = {
      accounts: [account('b', 'Bank'), account('c', 'Card')],
      transactions: [{ id: 't', account_id: 'c', occurred_on: '2026-11-03', amount_minor: 50000 }],
    };
    const csv = 'Date,Type,Account,To account,Amount\n2026-11-03,transfer,Bank,Card,500';
    expect(plan(csv, over)).toMatchObject({ near: [{ account: 'Card', amountMinor: 50000 }], transfers: [] });
    expect(plan(csv, { ...over, includeNear: true }).transfers).toHaveLength(1);
  });

  it('goes by the debit or credit column over what the type is called', () => {
    const p = plan('Date,Type,Debit,Credit\n2026-11-01,Payment,,500\n2026-11-02,Payment,20,');
    expect(p.transactions.map((t) => t.kind)).toEqual(['income', 'expense']);
  });
});
