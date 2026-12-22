import React, { useEffect, useRef, useState } from 'react';
import { shell } from 'electron';
import DOMPurify from 'dompurify';
import { useSettings } from '../contexts/SettingsContext';
import { mediaType, resolveRepoPath } from '../utils/media';
import type { LoadedSide } from './MediaPreview';

// Only what's in the document itself: no scripts, and no requests to anywhere.
const CONTENT_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'";

const STYLE = `
  body { margin: 0; padding: 16px 24px; background: var(--bg-primary); color: var(--text-primary);
    font: 14px/1.6 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; overflow-wrap: break-word; }
  h1, h2 { border-bottom: 1px solid var(--border-color); padding-bottom: 0.3em; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.4em 0 0.7em; }
  body > :first-child { margin-top: 0; }
  a { color: #4a9eea; }
  img { max-width: 100%; }
  code { font: 12px Consolas, Monaco, monospace; background: var(--bg-tertiary); padding: 0.2em 0.4em; border-radius: 4px; }
  pre { background: var(--bg-tertiary); padding: 12px; border-radius: 6px; overflow: auto; }
  pre code { padding: 0; }
  blockquote { margin: 0 0 1em; padding: 0 1em; color: var(--text-secondary); border-left: 4px solid var(--border-color); }
  table { border-collapse: collapse; display: block; overflow: auto; margin-bottom: 1em; }
  th, td { border: 1px solid var(--border-color); padding: 6px 12px; }
  hr { border: none; border-top: 1px solid var(--border-color); }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: var(--scrollbar-track); }
  ::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }
  .cell { border-left: 3px solid transparent; padding: 2px 0 2px 10px; margin-bottom: 14px; }
  .cell > :first-child { margin-top: 0; }
  .cell pre { margin: 4px 0; }
  .cell pre.output { background: none; border: 1px solid var(--border-color); }
  .cell-label { color: var(--text-secondary); font: 11px Consolas, Monaco, monospace; }
  .cell-changed { border-left-color: var(--warning-color); }
  .cell-added { border-left-color: var(--success-color); }
  .cell-removed { border-left-color: var(--danger-color); }
  .output-error { color: var(--danger-color); }
  .missing-image { color: var(--text-secondary); font-style: italic; }
`;

const THEME_VARIABLES = ['--bg-primary', '--bg-tertiary', '--text-primary', '--text-secondary', '--border-color',
  '--scrollbar-track', '--scrollbar-thumb', '--warning-color', '--success-color', '--danger-color'];

function decodeUri(uri: string): string {
  try {
    return decodeURIComponent(uri);
  } catch {
    return uri;
  }
}

/** Heading text as the anchor GitHub gives it, so tables of contents work. */
function headingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
}

/**
 * Make a complete page from untrusted HTML. Images in the repository are read at
 * the version being shown and inlined; remote ones are left as their alt text so
 * looking at a file never contacts a server.
 */
async function buildPage(content: string, side: LoadedSide): Promise<string> {
  // The renderer has full Node access, so nothing from the file may run. It's
  // sanitized here, and the frame it's shown in has scripts turned off as well.
  const html = DOMPurify.sanitize(content, {
    FORBID_TAGS: ['style', 'form', 'audio', 'video'],
  });
  // DOMParser documents are inert: images don't start loading.
  const page = new DOMParser().parseFromString(html, 'text/html');

  const slugs = new Map<string, number>();
  page.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach(heading => {
    const slug = headingSlug(heading.textContent || '');
    const uses = slugs.get(slug) || 0;
    slugs.set(slug, uses + 1);
    if (!heading.id)
      heading.id = uses ? `${slug}-${uses}` : slug;
  });

  await Promise.all(Array.from(page.querySelectorAll('img')).map(async image => {
    const src = image.getAttribute('src') || '';
    image.removeAttribute('srcset');
    if (src.startsWith('data:'))
      return;

    const isRemote = /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(src);
    const target = isRemote ? null : resolveRepoPath(side.path, decodeUri(src.split(/[?#]/)[0]));
    const type = target && mediaType(target);
    const bytes = type && type.kind === 'image' ? await side.read(target).catch((): null => null) : null;
    if (bytes) {
      image.setAttribute('src', `data:${type.mime};base64,${bytes.toString('base64')}`);
      return;
    }

    const placeholder = page.createElement('span');
    placeholder.className = 'missing-image';
    placeholder.title = src;
    placeholder.textContent = `[${isRemote ? 'remote image' : 'image not found'}: ${image.alt || src}]`;
    image.replaceWith(placeholder);
  }));

  const theme = getComputedStyle(document.body);
  const variables = THEME_VARIABLES.map(name => `${name}: ${theme.getPropertyValue(name)};`).join(' ');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${CONTENT_POLICY}">
    <style>:root { ${variables} } ${STYLE}</style></head><body>${page.body.innerHTML}</body></html>`;
}

interface SafePageProps {
  side: LoadedSide;
  // HTML made from the file. It's sanitized here, so it can hold anything.
  html: string;
}

/** HTML from a file in the repository, shown without letting it do anything. */
function SafePage({ side, html }: SafePageProps): React.ReactElement {
  const { settings } = useSettings();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    buildPage(html, side)
      .then(result => { if (!cancelled) setPage(result); })
      .catch(err => { if (!cancelled) setError(err?.message || String(err)); });
    return () => { cancelled = true; };
  }, [side, html, settings?.theme]);

  // Links open in the browser; following one inside the frame would replace the page.
  const handleLoad = () => {
    const doc = frameRef.current?.contentDocument;
    if (!doc)
      return;
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element).closest?.('a, area');
      if (!link)
        return;
      e.preventDefault();
      const href = link.getAttribute('href') || '';
      if (href.startsWith('#')) {
        const id = decodeUri(href.slice(1));
        (doc.getElementById(id) || doc.getElementsByName(id)[0])?.scrollIntoView();
      } else if (/^(https?|mailto):/i.test(href)) {
        shell.openExternal(href);
      }
    };
    doc.addEventListener('click', onClick);
    doc.addEventListener('auxclick', onClick);
  };

  if (error)
    return <div className="media-preview-message media-preview-error">{error}</div>;
  if (page === null)
    return <div className="media-preview-message">Loading...</div>;
  return (
    <iframe
      ref={frameRef}
      title={side.path}
      // Same-origin so the click handler can be attached; without allow-scripts
      // that gives the page itself nothing.
      sandbox="allow-same-origin"
      srcDoc={page}
      onLoad={handleLoad}
    />
  );
}

export default SafePage;
