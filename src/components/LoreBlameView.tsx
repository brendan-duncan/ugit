import React, { useEffect, useMemo, useState } from 'react';
import { LoreBlameRange, LoreClient } from '../lore';

interface LoreBlameViewProps {
  client: LoreClient;
  path: string;
  /** The working file's text, which the blame describes. */
  content: string;
  /** Open a revision's details. */
  onSelectRevision: (signature: string) => void;
}

interface BlameRevision { number: number; author: string; date: string; message: string; }

/** Shown in place of a revision for lines that don't have one. */
function outcomeLabel(outcome: string): string {
  switch (outcome) {
    case 'uncommitted': return 'not committed';
    case 'obliterated': return 'history removed';
    case 'binaryInHistory': return 'was binary';
    case 'linkUnavailable': return 'in a linked repository';
    default: return 'unknown';
  }
}

/** A file's lines next to the revision that last changed each of them. */
function LoreBlameView({ client, path, content, onSelectRevision }: LoreBlameViewProps) {
  const [ranges, setRanges] = useState<LoreBlameRange[] | null>(null);
  const [revisions, setRevisions] = useState<Map<string, BlameRevision>>(new Map());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRanges(null);
    setError(null);
    (async () => {
      const [blame, history] = await Promise.all([client.blame(path), client.fileHistory(path)]);
      const known = new Map<string, BlameRevision>(history.map(h => [h.signature, h]));
      // The file's history doesn't list revisions that came in through a merge.
      const missing = [...new Set(blame.map(b => b.revision))].filter((r): r is string => !!r && !known.has(r));
      for (let i = 0; i < missing.length && !cancelled; i += 4) {
        await Promise.all(missing.slice(i, i + 4).map(async (signature) => {
          const info = await client.revisionInfo(signature).catch(() => null);
          if (info) known.set(signature, info.revision);
        }));
      }
      if (cancelled) return;
      setRevisions(known);
      setRanges(blame);
    })().catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    return () => { cancelled = true; };
  }, [client, path, content]);

  const lines = useMemo(() => {
    const list = content.split(/\r?\n/);
    if (list[list.length - 1] === '') list.pop(); // the newline ending the last line
    return list;
  }, [content]);

  if (error) return <div className="lore-empty">{error}</div>;
  if (!ranges) return <div className="lore-empty">Finding who changed each line…</div>;

  return (
    <div className="lore-blame">
      {ranges.map((r) => {
        const rev = r.revision ? revisions.get(r.revision) : undefined;
        return (
          <React.Fragment key={r.first}>
            {r.revision ? (
              <button className="lore-blame-who" onClick={() => onSelectRevision(r.revision!)}
                title={rev ? `Revision ${rev.number}${rev.author ? ` by ${rev.author}` : ''}\n${rev.date}\n\n${rev.message}` : r.revision}>
                <span className="lore-history-num">{rev?.number ?? '?'}</span>
                <span className="lore-blame-text">{rev ? [rev.author, rev.message.split('\n')[0]].filter(Boolean).join(' · ') : r.revision.slice(0, 8)}</span>
              </button>
            ) : (
              <span className={`lore-blame-who none ${r.outcome}`}>{outcomeLabel(r.outcome)}</span>
            )}
            <pre className="lore-blame-nums">{Array.from({ length: r.last - r.first + 1 }, (_, i) => r.first + i).join('\n')}</pre>
            <pre className="lore-blame-code">{lines.slice(r.first - 1, r.last).join('\n')}</pre>
          </React.Fragment>
        );
      })}
    </div>
  );
}

export default LoreBlameView;
