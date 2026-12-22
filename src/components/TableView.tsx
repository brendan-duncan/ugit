import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FixedSizeList, ListChildComponentProps } from 'react-window';
import { fileExtension } from '../utils/media';
import { diffTables, parseDelimited } from '../utils/tableDiff';
import type { LoadedSide } from './MediaPreview';

// Kept in step with .table-view-row in the CSS.
const ROW_HEIGHT = 24;
const NUMBER_WIDTH = 60;
const MAX_COLUMN_WIDTH = 320;

/** A CSV or TSV file as a table, with what changed between versions marked in it. */
function TableView({ sides, isDiff }: { sides: LoadedSide[]; isDiff: boolean }): React.ReactElement {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>(200);
  const [changesOnly, setChangesOnly] = useState<boolean>(false);

  const table = useMemo(() => {
    const parsed = sides.map(side => parseDelimited(side.bytes.toString('utf8'), fileExtension(side.path) === 'tsv'));
    return isDiff ? diffTables(parsed[0], parsed[1]) : diffTables(null, parsed[0]);
  }, [sides, isDiff]);

  const counts = useMemo(() => {
    const result = { same: 0, changed: 0, added: 0, removed: 0 };
    table.rows.forEach(row => { result[row.status]++; });
    return result;
  }, [table]);

  const rows = useMemo(
    () => (changesOnly ? table.rows.filter(row => row.status !== 'same') : table.rows),
    [table, changesOnly]
  );

  // Sized from the text, in monospace; a sample is enough for a long file.
  const widths = useMemo(() => table.columns.map((column, i) => {
    let longest = column.name.length;
    for (const row of table.rows.slice(0, 500)) {
      const cell = row.cells[i];
      longest = Math.max(longest, cell.text.length + (cell.old === undefined ? 0 : cell.old.length + 3));
    }
    return Math.min(MAX_COLUMN_WIDTH, longest * 7.5 + 20);
  }), [table]);
  const totalWidth = widths.reduce((sum, width) => sum + width, NUMBER_WIDTH);

  useEffect(() => {
    const element = bodyRef.current;
    const measure = () => setHeight(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const Row = ({ index, style }: ListChildComponentProps) => {
    const row = rows[index];
    return (
      <div className={`table-view-row table-view-${row.status}`} style={{ ...style, width: totalWidth }}>
        <span className="table-view-number" style={{ width: NUMBER_WIDTH }}>{row.newNumber ?? row.oldNumber}</span>
        {row.cells.map((cell, i) => (
          <span
            key={i}
            className={`table-view-cell ${cell.old !== undefined ? 'table-view-cell-changed' : ''} table-view-column-${table.columns[i].status}`}
            style={{ width: widths[i] }}
            title={cell.old !== undefined ? `${cell.old} → ${cell.text}` : cell.text}
          >
            {cell.old !== undefined && <><del>{cell.old || '(empty)'}</del>{' '}</>}
            {cell.text}
          </span>
        ))}
      </div>
    );
  };

  return (
    <div className="table-view">
      <div className="preview-toolbar">
        <span>{table.rows.length.toLocaleString()} rows, {table.columns.length} columns</span>
        {isDiff && (
          <>
            <span className="preview-toolbar-note">
              {counts.changed} changed, {counts.added} added, {counts.removed} removed
            </span>
            <button className={changesOnly ? 'active' : ''} onClick={() => setChangesOnly(!changesOnly)}>
              Changed Rows Only
            </button>
          </>
        )}
      </div>
      <div className="table-view-scroll">
        <div className="table-view-inner" style={{ minWidth: totalWidth }}>
          <div className="table-view-row table-view-heading">
            <span className="table-view-number" style={{ width: NUMBER_WIDTH }}>1</span>
            {table.columns.map((column, i) => (
              <span
                key={i}
                className={`table-view-cell table-view-column-${column.status}`}
                style={{ width: widths[i] }}
                title={column.status === 'same' ? column.name : `${column.name} (column ${column.status})`}
              >
                {column.name}
              </span>
            ))}
          </div>
          <div className="table-view-body" ref={bodyRef}>
            {rows.length === 0
              ? <div className="media-preview-message">{changesOnly ? 'No rows changed.' : 'This table has no rows.'}</div>
              : (
                <FixedSizeList height={height} width="100%" itemCount={rows.length} itemSize={ROW_HEIGHT} style={{ overflowX: 'hidden' }}>
                  {Row}
                </FixedSizeList>
              )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default TableView;
