import React, { useMemo } from 'react';
import * as Diff2Html from 'diff2html';
import * as Diff2HtmlTypes from 'diff2html/lib/types';
import 'diff2html/bundles/css/diff2html.min.css';

interface LoreDiffViewProps {
  /** Renderer-ready unified diff text (from LoreClient.diffText). */
  diff: string;
  /** The file is binary, so there's no text to compare. */
  binary?: boolean;
  /** 'side-by-side' or 'line-by-line'. */
  outputFormat?: 'side-by-side' | 'line-by-line';
}

/**
 * Renders a unified diff via diff2html — the same renderer the git DiffViewer uses, so Lore
 * diffs look consistent. LoreClient.diffText() writes the git-style headers diff2html understands.
 */
function LoreDiffView({ diff, binary, outputFormat = 'line-by-line' }: LoreDiffViewProps) {
  const html = useMemo(() => {
    if (!diff.trim()) return '';
    return Diff2Html.html(diff, {
      drawFileList: false,
      outputFormat,
      matching: 'lines',
      diffStyle: 'word',
      renderNothingWhenEmpty: false,
      colorScheme: Diff2HtmlTypes.ColorSchemeType.AUTO,
    });
  }, [diff, outputFormat]);

  if (!diff.trim()) {
    return <div style={{ color: '#777', fontSize: 12, padding: 8 }}>{binary ? 'Binary file changed. There is no text to compare.' : '(no text differences)'}</div>;
  }

  return <div className="diff2html-container" dangerouslySetInnerHTML={{ __html: html }} />;
}

export default LoreDiffView;
