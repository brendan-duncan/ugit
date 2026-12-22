import React, { Suspense, useEffect, useState } from 'react';
import AudioView from './AudioView';
import FontView from './FontView';
import MarkdownView from './MarkdownView';
import NotebookView from './NotebookView';
import TableView from './TableView';
import { formatBytes } from '../utils/lfs';
import { imageDataUrl } from '../utils/imageUrl';
import { MediaKind, isLfsPointer, mediaType } from '../utils/media';
import './MediaPreview.css';

// three.js is large, so it's only loaded once a model is looked at.
const ModelView = React.lazy(() => import('./ModelView'));

/** One version of a file to preview. */
export interface MediaSide {
  label: string;
  path: string;
  /**
   * Read a repo-relative path as of this version, or null if it doesn't exist
   * there. Also used for files the previewed one refers to, such as textures.
   */
  read: (repoPath: string) => Promise<Buffer | null>;
}

/** A side whose bytes have been read. */
export interface LoadedSide extends MediaSide {
  bytes: Buffer;
}

// Kinds whose view arranges the versions itself rather than putting them in columns.
const OWN_LAYOUT = new Set<MediaKind>(['model', 'audio', 'font', 'table']);

interface MediaPreviewProps {
  kind: MediaKind;
  // Oldest first. Must be memoized: a new array reads everything again.
  sides: MediaSide[];
  // Changing this re-reads the sides, but the preview is only replaced if their
  // contents differ, so a repository refresh doesn't interrupt playback.
  refreshToken?: unknown;
}

interface LoadResult {
  sides: MediaSide[];
  loaded: LoadedSide[];
  errors: string[];
}

function sameContents(a: LoadResult, b: LoadResult): boolean {
  return a.sides === b.sides
    && a.errors.join('\n') === b.errors.join('\n')
    && a.loaded.length === b.loaded.length
    && a.loaded.every((side, i) => side.label === b.loaded[i].label && side.bytes.equals(b.loaded[i].bytes));
}

/** An image, a video, or a PDF in the browser's viewer, from bytes in memory. */
function MediaElement({ kind, side }: { kind: MediaKind; side: LoadedSide }): React.ReactElement {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<boolean>(false);

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setFailed(false);
    setError(null);
    if (kind === 'image') {
      let cancelled = false;
      setUrl(null);
      imageDataUrl(side.path, side.bytes)
        .then(result => { if (!cancelled) setUrl(result); })
        .catch(err => { if (!cancelled) setError(err?.message || String(err)); });
      return () => { cancelled = true; };
    }

    const blob = new Blob([side.bytes as Uint8Array<ArrayBuffer>], { type: mediaType(side.path)?.mime });
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [kind, side.bytes, side.path]);

  if (error)
    return <div className="media-preview-message media-preview-error">{error}</div>;
  if (failed)
    return <div className="media-preview-message">This file can't be shown. It may be damaged or use an unsupported codec.</div>;
  if (!url)
    return <div className="media-preview-message">Loading...</div>;

  const onError = () => setFailed(true);
  switch (kind) {
    case 'pdf':
      return <iframe src={url} title={side.path} />;
    case 'video':
      return <video controls src={url} onError={onError} />;
    default:
      return <img src={url} alt={side.path} onError={onError} />;
  }
}

/**
 * Shows a file as what it is - a player, a 3D view, a rendered page - with the
 * old version alongside the new one when there are two.
 */
function MediaPreview({ kind, sides, refreshToken }: MediaPreviewProps): React.ReactElement {
  const [result, setResult] = useState<LoadResult | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const next: LoadResult = { sides, loaded: [], errors: [] };
      const reads = await Promise.allSettled(sides.map(side => side.read(side.path)));
      reads.forEach((read, i) => {
        const side = sides[i];
        if (read.status === 'rejected')
          next.errors.push(`${side.label}: ${read.reason?.message || read.reason}`);
        else if (read.value && isLfsPointer(read.value))
          next.errors.push(`${side.label}: the Git LFS object for this version hasn't been downloaded.`);
        else if (read.value)
          next.loaded.push({ ...side, bytes: read.value });
      });
      if (!cancelled)
        setResult(prev => (prev && sameContents(prev, next) ? prev : next));
    };

    load();
    return () => { cancelled = true; };
  }, [sides, refreshToken]);

  // A result for other sides belongs to the file selected before this one.
  if (!result || result.sides !== sides)
    return <div className="media-preview-message">Loading...</div>;

  const { loaded, errors } = result;
  return (
    <div className={`media-preview media-preview-${kind}`}>
      {errors.map(error => <div key={error} className="media-preview-message media-preview-error">{error}</div>)}
      {loaded.length === 0 && errors.length === 0 && (
        <div className="media-preview-message">There is no content to preview.</div>
      )}
      {loaded.length > 0 && kind === 'model' && (
        <Suspense fallback={<div className="media-preview-message">Loading...</div>}>
          <ModelView sides={loaded} />
        </Suspense>
      )}
      {loaded.length > 0 && kind === 'audio' && <AudioView sides={loaded} />}
      {loaded.length > 0 && kind === 'font' && <FontView sides={loaded} />}
      {loaded.length > 0 && kind === 'table' && <TableView sides={loaded} isDiff={loaded.length === 2} />}
      {loaded.length > 0 && !OWN_LAYOUT.has(kind) && (
        <div className="media-preview-sides">
          {loaded.map((side, i) => (
            <div key={side.label} className="media-preview-side">
              <div className="media-preview-label">
                <span>{side.label}</span>
                <span className="media-preview-size">{formatBytes(side.bytes.length)}</span>
              </div>
              <div className="media-preview-content">
                {kind === 'markdown' ? <MarkdownView side={side} />
                  : kind === 'notebook' ? <NotebookView side={side} other={loaded[1 - i]} isOld={i === 0} />
                    : <MediaElement kind={kind} side={side} />}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default MediaPreview;
