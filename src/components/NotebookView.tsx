import React, { useMemo } from 'react';
import { marked } from 'marked';
import { diffArrays } from 'diff';
import SafePage from './SafePage';
import type { LoadedSide } from './MediaPreview';

type CellStatus = 'same' | 'changed' | 'added' | 'removed';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Notebooks store text as either a string or a list of lines. */
function joinText(value: unknown): string {
  return Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : '';
}

function readCells(side: LoadedSide): any[] {
  const notebook = JSON.parse(side.bytes.toString('utf8').replace(/^\uFEFF/, ''));
  // Version 3 and older kept the cells in worksheets.
  const cells = notebook.cells || (notebook.worksheets || []).flatMap((sheet: any) => sheet.cells || []);
  if (!Array.isArray(cells))
    throw new Error('This notebook has no cells.');
  return cells;
}

function imageTag(mime: string, data: string): string {
  const base64 = mime === 'image/svg+xml' ? Buffer.from(data).toString('base64') : data.replace(/\s/g, '');
  return `<p><img alt="output" src="data:${mime};base64,${escapeHtml(base64)}"></p>`;
}

function renderOutput(output: any): string {
  if (output.output_type === 'stream')
    return `<pre class="output">${escapeHtml(joinText(output.text))}</pre>`;
  if (output.output_type === 'error' || output.output_type === 'pyerr') {
    // Tracebacks are colored with terminal escape codes.
    const traceback = joinText((output.traceback || []).join('\n')).replace(/\x1b\[[0-9;]*m/g, '');
    return `<pre class="output output-error">${escapeHtml(traceback || `${output.ename}: ${output.evalue}`)}</pre>`;
  }

  // The same result in several forms, of which the richest is shown.
  const data = output.data || {};
  for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml']) {
    if (data[mime])
      return imageTag(mime, joinText(data[mime]));
  }
  if (data['text/html'])
    return `<div>${joinText(data['text/html'])}</div>`;
  if (data['text/markdown'])
    return marked.parse(joinText(data['text/markdown']), { async: false });
  const text = joinText(data['text/plain'] ?? output.text);
  return text ? `<pre class="output">${escapeHtml(text)}</pre>` : '';
}

function renderCell(cell: any, status: CellStatus): string {
  const source = joinText(cell.source ?? cell.input);
  let body: string;
  if (cell.cell_type === 'markdown') {
    // Pasted images are stored in the cell and referred to as attachment:name.
    const withImages = source.replace(/\(attachment:([^)\s]+)\)/g, (whole, name) => {
      const attachment = Object.entries(cell.attachments?.[name] || {})[0];
      return attachment ? `(data:${attachment[0]};base64,${joinText(attachment[1])})` : whole;
    });
    body = marked.parse(withImages, { gfm: true, async: false });
  } else {
    const label = cell.cell_type === 'code' ? `<div class="cell-label">[${cell.execution_count ?? ' '}]</div>` : '';
    body = `${label}<pre><code>${escapeHtml(source)}</code></pre>${(cell.outputs || []).map(renderOutput).join('')}`;
  }
  return `<div class="cell cell-${status}">${body}</div>`;
}

/** What each cell is compared by. Run counts change on every run and mean nothing. */
function cellKey(cell: any): string {
  const outputs = (cell.outputs || []).map(({ execution_count, metadata, ...output }: any) => output);
  return JSON.stringify([cell.cell_type, joinText(cell.source ?? cell.input), outputs]);
}

/** Mark each version's cells with how they differ from the other version. */
function compareCells(oldCells: any[], newCells: any[]): [CellStatus[], CellStatus[]] {
  const oldStatus: CellStatus[] = [];
  const newStatus: CellStatus[] = [];
  const changes = diffArrays(oldCells.map(cellKey), newCells.map(cellKey));
  changes.forEach((change, i) => {
    // Cells replaced by others in the same place were edited, not removed and added.
    const next = changes[i + 1];
    const previous = changes[i - 1];
    for (let n = 0; n < change.value.length; n++) {
      if (change.removed)
        oldStatus.push((next?.added && n < next.value.length) || (previous?.added && n < previous.value.length) ? 'changed' : 'removed');
      else if (change.added)
        newStatus.push((previous?.removed && n < previous.value.length) || (next?.removed && n < next.value.length) ? 'changed' : 'added');
      else {
        oldStatus.push('same');
        newStatus.push('same');
      }
    }
  });
  return [oldStatus, newStatus];
}

interface NotebookViewProps {
  side: LoadedSide;
  // The other version, if there is one, and whether it's the newer of the two.
  other?: LoadedSide;
  isOld?: boolean;
}

/** A Jupyter notebook as its cells and their saved outputs. Nothing in it is run. */
function NotebookView({ side, other, isOld = false }: NotebookViewProps): React.ReactElement {
  const { html, error } = useMemo(() => {
    try {
      const cells = readCells(side);
      let status: CellStatus[] = [];
      if (other) {
        try {
          const otherCells = readCells(other);
          status = isOld ? compareCells(cells, otherCells)[0] : compareCells(otherCells, cells)[1];
        } catch {
          // The other version is broken; this one can still be read.
        }
      }
      return { html: cells.map((cell, i) => renderCell(cell, status[i] || 'same')).join(''), error: null as string | null };
    } catch (err: any) {
      return { html: '', error: `This notebook can't be read: ${err?.message || err}` };
    }
  }, [side, other, isOld]);

  if (error)
    return <div className="media-preview-message media-preview-error">{error}</div>;
  return <SafePage side={side} html={html} />;
}

export default NotebookView;
