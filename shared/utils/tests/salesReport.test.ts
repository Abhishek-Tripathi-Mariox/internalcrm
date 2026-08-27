import { describe, expect, it } from 'vitest';
import { buildSalesReport, reportDateLabel, type SalesReportRow } from '../src/salesReport';

const row = (over: Partial<SalesReportRow> = {}): SalesReportRow => ({
  name: 'Tanish',
  company: null,
  status: 'Portfolio Shared',
  source: 'GMB',
  requirement: 'Quick commerce pharmacy delivery app.',
  note: 'Portfolio shared.',
  ownerName: 'Kimmy Verma',
  priority: 'MEDIUM',
  nextFollowUp: null,
  open: true,
  ...over,
});

describe('the daily sales report', () => {
  it('says so plainly when the day had no lead activity', () => {
    const text = buildSalesReport('2026-08-26', []);
    expect(text).toContain('DAILY SALES REPORT – 26 Aug 2026');
    expect(text).toContain('No lead activity was logged on this day.');
    // No empty summary with zeroes in it.
    expect(text).not.toContain('REPORT SUMMARY');
  });

  it('groups by owner, busiest first, and counts the split', () => {
    const text = buildSalesReport('2026-08-26', [
      row({ name: 'Nitish', ownerName: 'Nikhil Chand' }),
      row({ name: 'Tanish' }),
      row({ name: 'Arjun' }),
      row({ name: 'Ayush', ownerName: 'Nikhil Chand' }),
      row({ name: 'Idhika' }),
    ]);
    const kimmy = text.indexOf('👤 Kimmy Verma');
    const nikhil = text.indexOf('👤 Nikhil Chand');
    expect(kimmy).toBeGreaterThan(-1);
    // Three leads beats two, whichever order they arrived in.
    expect(kimmy).toBeLessThan(nikhil);
    expect(text).toContain('👤 Kimmy Verma  (3 leads)');
    expect(text).toContain('👤 Nikhil Chand  (2 leads)');
    expect(text).toContain('📞 Total Leads: 5');
    expect(text).toContain('• Kimmy Verma  : 3  (60%)');
    expect(text).toContain('• Nikhil Chand : 2  (40%)');
  });

  it('says "1 lead", not "1 leads"', () => {
    expect(buildSalesReport('2026-08-26', [row()])).toContain('(1 lead)');
  });

  it('lines the counts up on the widest label, counting emoji as one', () => {
    const text = buildSalesReport('2026-08-26', [
      row({ status: 'SOW Shared / Under Review' }),
      row({ name: 'B', status: 'SOW Shared / Under Review' }),
      row({ name: 'C', status: 'Budget Constraint' }),
    ]);
    // Both status lines put their colon in the same column.
    const statusLines = text
      .split('\n')
      .filter((l) => l.startsWith('📌 ') && l.includes(' : '));
    const columns = statusLines.map((l) => [...l].indexOf(':'));
    expect(new Set(columns).size).toBe(1);
    expect(text).toContain('📌 SOW Shared / Under Review : 2');
    expect(text).toContain('📌 Budget Constraint         : 1');
  });

  it('fills in a dash where the day left a field empty', () => {
    const text = buildSalesReport('2026-08-26', [
      row({ requirement: null, note: '   ' }),
    ]);
    expect(text).toContain('💼 Requirement : —');
    expect(text).toContain('📝 Note        : —');
  });

  it('chases only the leads still open, most urgent first', () => {
    const text = buildSalesReport('2026-08-26', [
      row({ name: 'Low one', priority: 'LOW' }),
      row({ name: 'Won deal', priority: 'CRITICAL', open: false }),
      row({ name: 'Urgent one', priority: 'CRITICAL' }),
      row({ name: 'Middle one', priority: 'HIGH' }),
    ]);
    const followUps = text
      .slice(text.indexOf('🎯 Priority Follow-ups'))
      .split('\n')
      .slice(1)
      .filter(Boolean);
    expect(followUps).toEqual([
      '• Urgent one — Kimmy Verma',
      '• Middle one — Kimmy Verma',
      '• Low one — Kimmy Verma',
    ]);
    // A closed deal is not a follow-up, whatever its priority says.
    expect(followUps.join()).not.toContain('Won deal');
  });

  it('does not leave an empty follow-up heading when everything closed', () => {
    const text = buildSalesReport('2026-08-26', [row({ open: false })]);
    expect(text).toContain('• None — every lead touched today is closed.');
  });

  it('writes the date the way a person reads it', () => {
    expect(reportDateLabel('2026-08-26')).toBe('26 Aug 2026');
    expect(reportDateLabel('2026-01-01')).toBe('1 Jan 2026');
  });
});
