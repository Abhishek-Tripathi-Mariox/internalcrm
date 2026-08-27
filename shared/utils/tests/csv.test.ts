import { describe, expect, it } from 'vitest';
import { parseCsv, stampedFilename, toCsv } from '../src/index';

interface Row {
  name: string;
  note: string | null;
  value: number;
}

const columns = [
  { header: 'name', value: (r: Row) => r.name },
  { header: 'note', value: (r: Row) => r.note },
  { header: 'value', value: (r: Row) => r.value },
];

describe('CSV export', () => {
  it('writes the header even when there is nothing to export', () => {
    expect(toCsv<Row>([], columns)).toBe('name,note,value');
  });

  it('keeps a value that contains a comma, a quote or a newline in one cell', () => {
    const csv = toCsv<Row>(
      [
        { name: 'Sharma, Rahul', note: 'said "call back"', value: 1 },
        { name: 'Two\nLines', note: null, value: 2 },
      ],
      columns,
    );
    const [head, ...rows] = csv.split('\r\n');
    expect(head).toBe('name,note,value');
    // The comma is inside quotes, so the row is still three cells.
    expect(rows[0]).toBe('"Sharma, Rahul","said ""call back""",1');
    // A newline inside a quoted cell is legal CSV — the row is not split.
    expect(rows[1]).toBe('"Two\nLines",,2');
  });

  it('stops a spreadsheet treating typed text as a formula', () => {
    // What a lead's name or requirement can contain. Excel would run these on
    // open; the apostrophe is what makes them text again.
    const csv = toCsv<Row>(
      [
        { name: '=1+1', note: '+91 98100 11111', value: 0 },
        { name: '@handle', note: '-5 discount', value: 0 },
      ],
      columns,
    );
    const rows = csv.split('\r\n').slice(1);
    expect(rows[0]).toBe("'=1+1,'+91 98100 11111,0");
    expect(rows[1]).toBe("'@handle,'-5 discount,0");
  });

  it('leaves an empty cell for null and undefined, not the word', () => {
    const csv = toCsv<Row>([{ name: '', note: null, value: 0 }], columns);
    expect(csv.split('\r\n')[1]).toBe(',,0');
  });

  it('names the file by the day it was taken', () => {
    expect(stampedFilename('leads', new Date(2026, 7, 27))).toBe('leads-2026-08-27.csv');
  });
});

describe('reading a CSV back', () => {
  it('keeps a quoted comma, quote and newline inside one cell', () => {
    const rows = parseCsv(
      'name,note\r\n"Sharma, Rahul","said ""call back"""\r\n"Two\nLines",plain\r\n',
    );
    expect(rows).toEqual([
      ['name', 'note'],
      ['Sharma, Rahul', 'said "call back"'],
      ['Two\nLines', 'plain'],
    ]);
  });

  it('survives what a spreadsheet actually writes', () => {
    // A BOM, CRLF endings, a trailing newline and a blank line in the middle.
    const rows = parseCsv('﻿a,b\r\n1,2\r\n\r\n3,4\r\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('reads a file that was written by our own export', () => {
    const csv = toCsv<Row>(
      [{ name: '=1+1', note: 'has, comma', value: 3 }],
      columns,
    );
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(['name', 'note', 'value']);
    // The formula guard survives the round trip as visible text, which is the
    // point — it must not be silently turned back into a formula.
    expect(rows[1]).toEqual(["'=1+1", 'has, comma', '3']);
  });

  it('is empty for an empty file, not a row of nothing', () => {
    expect(parseCsv('')).toEqual([]);
    expect(parseCsv('\n\n')).toEqual([]);
  });
});
