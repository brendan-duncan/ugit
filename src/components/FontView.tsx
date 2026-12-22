import React, { useEffect, useState } from 'react';
import { formatBytes } from '../utils/lfs';
import type { LoadedSide } from './MediaPreview';

const SAMPLE = 'The quick brown fox jumps over the lazy dog';
const CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 !?&@#$%()[]{}*+-=/\\.,:;\'"';
const SIZES = [14, 20, 32, 56];

let nextFontId = 0;

function FontSample({ side, text }: { side: LoadedSide; text: string }): React.ReactElement {
  const [family, setFamily] = useState<string | null>(null);
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    // Its own name for each file, so two versions of a font don't collide.
    const name = `ugit-preview-${nextFontId++}`;
    const face = new FontFace(name, new Uint8Array(side.bytes));
    let cancelled = false;
    setFamily(null);
    setFailed(false);
    face.load()
      .then(() => {
        if (cancelled)
          return;
        document.fonts.add(face);
        setFamily(name);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      document.fonts.delete(face);
    };
  }, [side.bytes]);

  if (failed)
    return <div className="media-preview-message">This font can't be loaded. It may be damaged.</div>;
  if (!family)
    return <div className="media-preview-message">Loading...</div>;
  return (
    // No fallback to a similar font: a missing character should look missing.
    <div className="font-view-samples" style={{ fontFamily: `"${family}", monospace` }}>
      {SIZES.map(size => <div key={size} style={{ fontSize: size }}>{text || SAMPLE}</div>)}
      <div className="font-view-characters">{CHARACTERS}</div>
    </div>
  );
}

/** Sample text in each version of a font. */
function FontView({ sides }: { sides: LoadedSide[] }): React.ReactElement {
  const [text, setText] = useState<string>('');
  return (
    <>
      <div className="preview-toolbar">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type to change the sample text" />
      </div>
      <div className="media-preview-sides">
        {sides.map(side => (
          <div key={side.label} className="media-preview-side">
            <div className="media-preview-label">
              <span>{side.label}</span>
              <span className="media-preview-size">{formatBytes(side.bytes.length)}</span>
            </div>
            <FontSample side={side} text={text} />
          </div>
        ))}
      </div>
    </>
  );
}

export default FontView;
