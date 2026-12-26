import React, { useEffect } from 'react';
import { LoreClient, LoreNotification } from '../lore';
import './Dialog.css';

interface LoreActivityDialogProps {
  client: LoreClient;
  activity: LoreNotification[];
  live: boolean;
  onClose: () => void;
}

/** One sentence describing a repository event. */
export function describeActivity(client: LoreClient, e: LoreNotification): string {
  const who = e.user ? client.nameOfUser(e.user) : 'Someone';
  const branch = e.branch ? client.nameOfBranch(e.branch) : 'a branch';
  const files = !e.paths?.length ? 'files' : e.paths.length <= 3 ? e.paths.join(', ') : `${e.paths.length} files`;
  switch (e.type) {
    case 'notificationBranchPushed': return `${who} pushed revision ${e.revisionNumber} to ${branch}`;
    case 'notificationBranchCreated': return `${who} created branch ${branch}`;
    case 'notificationBranchDeleted': return `${who} deleted branch ${branch}`;
    case 'notificationResourceLocked': return `${who} locked ${files}`;
    case 'notificationResourceUnlocked': return `${who} unlocked ${files}`;
    case 'notificationRepositoryRenamed': return `${who} renamed the repository`;
    default: return e.type;
  }
}

/** Pushes, locks and branches from everyone working on the repository, as they happen. */
function LoreActivityDialog({ client, activity, live, onClose }: LoreActivityDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog-content" onClick={(e) => e.stopPropagation()} style={{ minWidth: 520 }}>
        <div className="dialog-header"><h3>Recent Activity</h3></div>
        <div className="dialog-body">
          <div className="dialog-message">
            {live
              ? 'Listening for pushes, locks and new branches on the server.'
              : 'Not connected to the server, so new events don\'t show up here. ugit keeps trying.'}
          </div>
          <div style={{ maxHeight: 360, overflow: 'auto' }}>
            {activity.length ? activity.map((e, i) => (
              <div key={`${e.time}:${i}`} style={{ display: 'flex', gap: 10, padding: '3px 0', fontSize: '0.85rem' }}>
                <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{new Date(e.time).toLocaleTimeString()}</span>
                <span style={{ wordBreak: 'break-word' }} title={e.paths?.join('\n')}>{describeActivity(client, e)}</span>
              </div>
            )) : <div style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>Nothing yet since this repository was opened.</div>}
          </div>
        </div>
        <div className="dialog-footer">
          <button className="button-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

export default LoreActivityDialog;
