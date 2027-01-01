import { describe, expect, it } from 'vitest';
import { parseCsv } from './parseCsv';

describe('parseCsv', () => {
  it('handles quoted fields with commas', () => {
    const rows = parseCsv('a,b,c\n1,"2,3",4\n');
    expect(rows).toEqual([
      ['a', 'b', 'c'],
      ['1', '2,3', '4'],
    ]);
  });

  it('handles escaped quotes', () => {
    const rows = parseCsv('a,b\n"hello ""world""","x"\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['hello "world"', 'x'],
    ]);
  });

  it('handles CRLF line endings', () => {
    const rows = parseCsv('a,b\r\n1,2\r\n');
    expect(rows).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});
