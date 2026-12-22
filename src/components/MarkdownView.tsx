import React, { useMemo } from 'react';
import { marked } from 'marked';
import SafePage from './SafePage';
import type { LoadedSide } from './MediaPreview';

/** A markdown file as a rendered page. */
function MarkdownView({ side }: { side: LoadedSide }): React.ReactElement {
  const html = useMemo(() => {
    // Front matter isn't markdown; show it as the YAML it is.
    const source = side.bytes.toString('utf8').replace(/^\uFEFF/, '')
      .replace(/^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/, '```yaml\n$1\n```\n\n');
    return marked.parse(source, { gfm: true, async: false });
  }, [side]);
  return <SafePage side={side} html={html} />;
}

export default MarkdownView;
