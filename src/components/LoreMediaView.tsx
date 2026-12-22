import React, { useEffect, useMemo, useState } from 'react';
import MediaPreview, { MediaSide } from './MediaPreview';
import { imageDataUrl } from '../utils/imageUrl';
import type { MediaKind } from '../utils/media';

export type LoreMediaKind = Exclude<MediaKind, 'markdown' | 'table' | 'notebook'>;

interface LoreMediaViewProps {
  kind: LoreMediaKind;
  /** Repo-relative path of the file. */
  name: string;
  /** Reads another file at the same version, for the textures a model refers to. */
  readFile?: (path: string, side: 'new' | 'old') => Promise<Buffer | null>;
  /** Data URL of the current/new version (working tree, or the newer revision). */
  newUrl: string | null;
  /** Data URL of the old version (a previous revision) — present only when diffing. */
  oldUrl?: string | null;
  /** Loading the old version. */
  loadingOld?: boolean;
}

type ImageMode = 'side' | 'swipe' | 'onion';

const PANEL: React.CSSProperties = {
  background: 'var(--bg-secondary)', border: '1px solid var(--border-color)',
  maxWidth: '100%', maxHeight: '100%', objectFit: 'contain',
};

function dataUrlBytes(url: string): Buffer {
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
}

/** The URL to show for an image, once converted if it's a format the browser can't. */
function useImageUrl(kind: LoreMediaKind, name: string, url: string | null | undefined): string | null {
  const [converted, setConverted] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setConverted(null);
    if (kind === 'image' && url) {
      imageDataUrl(name, dataUrlBytes(url))
        .then(result => { if (!cancelled) setConverted(result); })
        .catch(error => console.error(`Error decoding ${name}:`, error));
    }
    return () => { cancelled = true; };
  }, [kind, name, url]);
  return converted;
}

/**
 * Media viewer/differ for images, audio, video, 3D models, PDFs and fonts.
 * With only a new version it displays the asset; with an old version too it offers an image
 * diff (side-by-side / swipe / onion) or, for the rest, shows both versions together.
 */
function LoreMediaView({ kind, name, readFile, newUrl: newData, oldUrl: oldData, loadingOld }: LoreMediaViewProps) {
  const [mode, setMode] = useState<ImageMode>('side');
  const [split, setSplit] = useState(50); // % for swipe/onion

  const newUrl = useImageUrl(kind, name, newData);
  const oldUrl = useImageUrl(kind, name, oldData);

  const previewSides = useMemo((): MediaSide[] => {
    const side = (label: string, url: string, version: 'new' | 'old'): MediaSide => ({
      label,
      path: name,
      read: async (path) => path === name
        ? dataUrlBytes(url)
        : readFile?.(path, version) ?? null,
    });
    return [oldData && side('Previous', oldData, 'old'), newData && side('Current', newData, 'new')].filter(Boolean) as MediaSide[];
  }, [name, newData, oldData, readFile]);

  if (kind !== 'image') {
    if (loadingOld)
      return <div className="lore-empty">Loading previous version…</div>;
    return previewSides.length > 0
      ? <MediaPreview kind={kind} sides={previewSides} />
      : <div className="lore-empty">This file is missing or too large to preview.</div>;
  }

  // image
  if (!oldUrl) {
    return (
      <div style={{ padding: 10, textAlign: 'center' }}>
        {newUrl ? <img src={newUrl} alt={name} style={PANEL} /> : <div className="lore-empty">no image</div>}
      </div>
    );
  }

  return (
    <div style={{ padding: 10 }}>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8, alignItems: 'center' }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>image diff:</span>
        <button className={`lore-chip ${mode === 'side' ? 'active' : ''}`} style={{ cursor: 'pointer' }} onClick={() => setMode('side')}>Side by side</button>
        <button className={`lore-chip ${mode === 'swipe' ? 'active' : ''}`} style={{ cursor: 'pointer' }} onClick={() => setMode('swipe')}>Swipe</button>
        <button className={`lore-chip ${mode === 'onion' ? 'active' : ''}`} style={{ cursor: 'pointer' }} onClick={() => setMode('onion')}>Onion</button>
        {loadingOld && <span className="lore-empty">loading old…</span>}
      </div>

      {mode === 'side' && (
        <div style={{ display: 'flex', gap: 10 }}>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <div className="lore-detail-header" style={{ padding: 2 }}>Old</div>
            <img src={oldUrl} alt="old" style={PANEL} />
          </div>
          <div style={{ flex: 1, textAlign: 'center' }}>
            <div className="lore-detail-header" style={{ padding: 2 }}>New</div>
            <img src={newUrl ?? ''} alt="new" style={PANEL} />
          </div>
        </div>
      )}

      {(mode === 'swipe' || mode === 'onion') && (
        <>
          <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%' }}>
            <img src={oldUrl} alt="old" style={{ ...PANEL, display: 'block' }} />
            <img
              src={newUrl ?? ''}
              alt="new"
              style={{
                ...PANEL, position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
                ...(mode === 'swipe'
                  ? { clipPath: `inset(0 ${100 - split}% 0 0)` }
                  : { opacity: split / 100 }),
              }}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{mode === 'swipe' ? 'old' : 'old'}</span>
            <input type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} style={{ flex: 1 }} />
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>new</span>
          </div>
        </>
      )}
    </div>
  );
}

export default LoreMediaView;
