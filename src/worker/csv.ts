// Small CSV reader and writer. Reading handles quoted fields, "" escapes, commas and line
// breaks inside quotes, CRLF/LF/CR line ends, a leading UTF-8 BOM and blank lines.
// Writing (escapeCsvCell) is for exports.

export class CsvError extends Error {
  constructor(public code: 'unterminated_quote') {
    super(code);
  }
}

// Throws CsvError when a quoted field is never closed (the rest of the file would otherwise
// be swallowed into one cell).
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;

  const endRow = () => {
    row.push(cell);
    cell = '';
    // A line with nothing on it is not a record.
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
        } else {
          quoted = false;
          i++;
        }
      } else {
        cell += ch;
        i++;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
      i++;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      endRow();
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      cell += ch;
      i++;
    }
  }
  if (quoted) throw new CsvError('unterminated_quote');
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

// For writing CSV files people open in a spreadsheet: always quote, and neutralise cells that
// a spreadsheet would run as a formula by prefixing a single quote.
export function escapeCsvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
