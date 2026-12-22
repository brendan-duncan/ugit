import React, { useState } from 'react';
import { shell } from 'electron';
import { useSettings } from '../contexts/SettingsContext';
import { linkifyMessage } from '../utils/issueLinks';
import { avatarUrl, authorInitials } from '../utils/avatars';
import DiffViewer from './DiffViewer';
import GitAdapter from '../git/GitAdapter';
import { Commit, CommitFile } from '../git/GitAdapter';
import './CommitInfo.css';

interface CommitInfoProps {
  commit: Commit | null;
  files: CommitFile[];
  loadingFiles?: boolean;
  gitAdapter: GitAdapter;
}

function CommitInfo({ commit, files, loadingFiles = false, gitAdapter }: CommitInfoProps) {
  const { getSetting } = useSettings();
  const [expandedFiles, setExpandedFiles] = useState<{[key: string]: boolean}>({});
  const [fileDiffs, setFileDiffs] = useState<{[key: string]: string}>({});

  /**
   * Render a message with its issue references and URLs as links. The pattern and
   * the URL template are the user's, since what a reference looks like is a
   * per-project convention.
   */
  const renderMessage = (text: string): React.ReactNode => {
    const parts = linkifyMessage(text, getSetting('issueTrackerPattern') || '', getSetting('issueTrackerUrl') || '');
    if (parts.length === 0)
      return text;

    return parts.map((part, index) => part.url
      ? (
        <a
          key={index}
          className="commit-info-link"
          href={part.url}
          title={part.url}
          onClick={(e) => { e.preventDefault(); shell.openExternal(part.url as string); }}
        >
          {part.text}
        </a>
      )
      : <React.Fragment key={index}>{part.text}</React.Fragment>);
  };

  if (!commit) {
    return (
      <div className="commit-info">
        <div className="commit-info-empty">Select a commit to view details</div>
      </div>
    );
  }

  const getStatusLabel = (status: string): string => {
    switch (status) {
      case 'M': return 'Modified';
      case 'A': return 'Added';
      case 'D': return 'Deleted';
      case 'R': return 'Renamed';
      case 'C': return 'Copied';
      default: return status;
    }
  };

  const getStatusClass = (status: string): string => {
    switch (status) {
      case 'M': return 'file-modified';
      case 'A': return 'file-added';
      case 'D': return 'file-deleted';
      case 'R': return 'file-renamed';
      case 'C': return 'file-copied';
      default: return '';
    }
  };

  const toggleFileExpansion = async (filePath: string, index: number): Promise<void> => {
    const key = `${filePath}-${index}`;

    if (expandedFiles[key]) {
      // Collapse
      setExpandedFiles(prev => ({ ...prev, [key]: false }));
    } else {
      // Expand and load diff if not already loaded
      setExpandedFiles(prev => ({ ...prev, [key]: true }));

      if (!fileDiffs[key]) {
        try {
          // Load diff for this specific file from commit
          const diffResult = await gitAdapter.show(commit.hash, filePath);

          setFileDiffs(prev => ({
            ...prev,
            [key]: diffResult
          }));
        } catch (error: any) {
          console.error(`Error loading diff for ${filePath}:`, error);
          setFileDiffs(prev => ({
            ...prev,
            [key]: `Error loading diff: ${error.message}`
          }));
        }
      }
    }
  };

  return (
    <div className="commit-info">
      <div className="commit-info-header">
        <h4>Commit Details</h4>
      </div>
      <div className="commit-info-content">
        <div className="commit-info-row">
          <span className="commit-info-label">Hash:</span>
          <span className="commit-info-value">{commit.hash}</span>
        </div>
        <div className="commit-info-row">
          <span className="commit-info-label">Author:</span>
          <span className="commit-info-value commit-info-author">
            {getSetting('showAvatars') ? (
              <img
                className="commit-info-avatar"
                src={avatarUrl(commit.author_email, 32)}
                alt=""
                title={commit.author_email}
              />
            ) : (
              <span className="commit-info-avatar commit-info-initials" title={commit.author_email}>
                {authorInitials(commit.author_name)}
              </span>
            )}
            {commit.author_name} &lt;{commit.author_email}&gt;
          </span>
        </div>
        <div className="commit-info-row">
          <span className="commit-info-label">Date:</span>
          <span className="commit-info-value">{commit.date}</span>
        </div>
        <div className="commit-info-row">
          <span className="commit-info-label">Message:</span>
          <span className="commit-info-value commit-full-message">{renderMessage(commit.message)}</span>
        </div>
        {commit.body && (
          <div className="commit-info-row">
            <span className="commit-info-label">Body:</span>
            <pre className="commit-info-value commit-body">{renderMessage(commit.body)}</pre>
          </div>
        )}
        {(files && files.length > 0) || loadingFiles ? (
          <div className="commit-info-row">
            <span className="commit-info-label">
              Files Changed {loadingFiles ? (
                <span className="commit-info-loading-spinner"></span>
              ) : (
                `(${files.length})`
              )}:
            </span>
            <div className="commit-info-value commit-files-list">
              {loadingFiles && files.length === 0 ? (
                <div className="commit-files-loading">Loading files...</div>
              ) : (
                files.map((file, index) => {
                const key = `${file.path}-${index}`;
                const isExpanded = expandedFiles[key];
                const diff = fileDiffs[key];

                return (
                  <div key={index} className="commit-file-tree-item">
                    <div
                      className={`commit-file-item ${getStatusClass(file.status)} ${isExpanded ? 'expanded' : ''}`}
                      onClick={() => toggleFileExpansion(file.path, index)}
                    >
                      <span className="commit-file-expand-icon">
                        {isExpanded ? '▼' : '▶'}
                      </span>
                      <span className="commit-file-status">{getStatusLabel(file.status)}</span>
                      <span className="commit-file-path">{file.path}</span>
                    </div>
                    {isExpanded && (
                      <div className="commit-file-diff-container">
                        {diff !== undefined ? (
                          <div className="commit-file-diff">
                            <DiffViewer
                              file={{ path: file.path, diff, status: file.status }}
                              gitAdapter={gitAdapter}
                              isStaged={false}
                              revisions={{ old: `${commit.hash}^`, new: commit.hash }}
                              showChunkControls={false}
                            />
                          </div>
                        ) : (
                          <div className="commit-file-diff-loading">Loading diff...</div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default CommitInfo;
