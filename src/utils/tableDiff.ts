import { diffArrays } from 'diff';

export type RowStatus = 'same' | 'changed' | 'added' | 'removed';

export interface TableRow {
  status: RowStatus;
  // Row numbers in each version, counting the heading as 1.
  oldNumber?: number;
  newNumber?: number;
  cells: { text: string; old?: string }[];
}

export interface TableColumn {
  name: string;
  status: 'same' | 'added' | 'removed';
}

export interface Table {
  columns: TableColumn[];
  rows: TableRow[];
}

// Past this many differences, finding the smallest diff takes too long; rows are
// then compared by position.
const MAX_EDITS = 5000;

/** Parse delimited text, quoted fields included. */
export function parseDelimited(text: string, isTsv: boolean): string[][] {
  const source = text.replace(/^\uFEFF/, '');
  let delimiter = '\t';
  if (!isTsv) {
    // Some locales' spreadsheets write "CSV" with semicolons.
    const heading = source.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
    const count = (char: string) => heading.split(char).length;
    delimiter = [',', ';', '\t'].reduce((best, char) => (count(char) > count(best) ? char : best));
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"')
        field += char;
      else if (source[i + 1] === '"')
        field += source[++i];
      else
        quoted = false;
    } else if (char === '"' && field === '') {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n')
        i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Pairs of [old index, new index]; one is -1 for an item only the other has. */
function align(oldKeys: string[], newKeys: string[]): [number, number][] {
  const changes = diffArrays(oldKeys, newKeys, { maxEditLength: MAX_EDITS });
  if (!changes) {
    return Array.from({ length: Math.max(oldKeys.length, newKeys.length) }, (_, i): [number, number] =>
      [i < oldKeys.length ? i : -1, i < newKeys.length ? i : -1]);
  }
  const pairs: [number, number][] = [];
  let oldIndex = 0;
  let newIndex = 0;
  for (const change of changes) {
    for (let i = 0; i < change.value.length; i++)
      pairs.push([change.added ? -1 : oldIndex++, change.removed ? -1 : newIndex++]);
  }
  return pairs;
}

/** Headings made unique, so repeated names line up in order. */
function columnKeys(heading: string[]): string[] {
  const seen = new Map<string, number>();
  return heading.map(name => {
    const n = seen.get(name) || 0;
    seen.set(name, n + 1);
    return JSON.stringify([name, n]);
  });
}

/**
 * Compare two tables whose first rows are headings. Columns are matched by name,
 * and rows by content, so inserting either doesn't mark everything after it.
 * With no old table, everything is unmarked.
 */
export function diffTables(oldRows: string[][] | null, newRows: string[][]): Table {
  if (!oldRows) {
    const width = newRows.reduce((max, row) => Math.max(max, row.length), 0);
    return {
      columns: Array.from({ length: width }, (_, i): TableColumn => ({ name: newRows[0]?.[i] ?? '', status: 'same' })),
      rows: newRows.slice(1).map((row, i) => ({
        status: 'same', newNumber: i + 2, cells: Array.from({ length: width }, (_, c) => ({ text: row[c] ?? '' }))
      })),
    };
  }

  // Rows can be longer than the heading; give the extra columns blank names.
  const widen = (rows: string[][]) => {
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
    return Array.from({ length: width }, (_, i) => rows[0]?.[i] ?? '');
  };
  const oldHeading = widen(oldRows);
  const newHeading = widen(newRows);
  const columnPairs = align(columnKeys(oldHeading), columnKeys(newHeading));
  const columns = columnPairs.map(([o, n]): TableColumn => ({
    name: n >= 0 ? newHeading[n] : oldHeading[o],
    status: o < 0 ? 'added' : n < 0 ? 'removed' : 'same'
  }));

  // Added and removed columns are marked in the heading, not on every row.
  const shared = columnPairs.filter(([o, n]) => o >= 0 && n >= 0);
  const oldKeys = oldRows.slice(1).map(row => JSON.stringify(shared.map(([o]) => row[o] ?? '')));
  const newKeys = newRows.slice(1).map(row => JSON.stringify(shared.map(([, n]) => row[n] ?? '')));

  const rows: TableRow[] = [];
  const push = (o: number, n: number) => {
    const oldRow = o >= 0 ? oldRows[o + 1] : null;
    const newRow = n >= 0 ? newRows[n + 1] : null;
    let changed = false;
    const cells = columnPairs.map(([oc, nc]) => {
      const before = oldRow && oc >= 0 ? oldRow[oc] ?? '' : undefined;
      const after = newRow && nc >= 0 ? newRow[nc] ?? '' : undefined;
      if (oldRow && newRow && oc >= 0 && nc >= 0 && before !== after) {
        changed = true;
        return { text: after, old: before };
      }
      return { text: after ?? before ?? '' };
    });
    rows.push({
      status: !oldRow ? 'added' : !newRow ? 'removed' : changed ? 'changed' : 'same',
      oldNumber: oldRow ? o + 2 : undefined,
      newNumber: newRow ? n + 2 : undefined,
      cells
    });
  };

  // An edited row comes out of the diff as one removed and one added. Pair those
  // up within each run of changes: by the first column, which is usually an id,
  // then by position for what's left if there are as many of one as the other.
  let removed: number[] = [];
  let added: number[] = [];
  const flush = () => {
    const firstCell = (row: string[], column?: number) => (column === undefined ? '' : row[column] ?? '');
    const byId = new Map<string, number[]>();
    removed.forEach(o => {
      const id = firstCell(oldRows[o + 1], shared[0]?.[0]);
      byId.set(id, [...(byId.get(id) || []), o]);
    });
    const partner = new Map<number, number>();
    added.forEach(n => {
      const id = firstCell(newRows[n + 1], shared[0]?.[1]);
      const match = id === '' ? undefined : byId.get(id)?.shift();
      if (match !== undefined)
        partner.set(n, match);
    });
    const matched = new Set(partner.values());
    const loose = removed.filter(o => !matched.has(o));
    const looseAdded = added.filter(n => !partner.has(n));
    if (loose.length === looseAdded.length)
      looseAdded.forEach((n, i) => partner.set(n, loose[i]));
    const paired = new Set(partner.values());
    removed.filter(o => !paired.has(o)).forEach(o => push(o, -1));
    added.forEach(n => push(partner.get(n) ?? -1, n));
    removed = [];
    added = [];
  };
  for (const [o, n] of align(oldKeys, newKeys)) {
    if (o >= 0 && n >= 0) {
      flush();
      push(o, n);
    } else if (o >= 0) {
      removed.push(o);
    } else {
      added.push(n);
    }
  }
  flush();
  return { columns, rows };
}
