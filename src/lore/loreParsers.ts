// Map the events of `lore <command> --json` to ugit's Lore types. Pure functions: no process or
// file access, so they can be checked against captured output (docs/lore-cli-output-samples.md).

import { LoreEvent } from './loreProcess';
import {
  LoreStatus,
  LoreFileChange,
  LoreChangeType,
  LoreChangeSection,
  LoreSyncState,
  LoreRevision,
  LoreRevisionRef,
  LoreRevisionDetail,
  LoreCommitResult,
  LoreFileDiff,
  LoreBranchRef,
  LorePushResult,
  LoreSyncResult,
  LoreMergeResult,
  LoreBranchOpResult,
  LoreLock,
  LoreLink,
  LoreLayer,
  LoreTreeNode,
  LoreFileInfo,
  LoreFileHistoryEntry,
  LoreBlameRange,
  LoreBisectStep,
  LoreSharedStoreInfo,
  LoreMetadataEntry,
  LoreBranchDiff,
  LoreRemoteRepo,
  LoreUnmergeable,
  LoreInstance,
  LoreNotification,
  ZERO_SIGNATURE,
} from './types';

/** Resolves a branch ID to its name (or gives the ID back when it isn't known). */
export type BranchNamer = (id: string) => string;

const sameId: BranchNamer = id => id;

/** Lore's file actions, as ugit's one-letter codes. `keep` is a file whose content changed. */
const ACTIONS: Record<string, { code: string; change: LoreChangeType }> = {
  keep: { code: 'M', change: 'modified' },
  add: { code: 'A', change: 'added' },
  delete: { code: 'D', change: 'deleted' },
  move: { code: 'R', change: 'moved' },
  copy: { code: 'C', change: 'copied' },
};

function actionOf(action: string): { code: string; change: LoreChangeType } {
  return ACTIONS[action] ?? { code: '?', change: 'unknown' };
}

function isZero(signature: string | undefined): boolean {
  return !signature || signature === ZERO_SIGNATURE;
}

function all(events: LoreEvent[], tagName: string): any[] {
  return events.filter(e => e.tagName === tagName).map(e => e.data);
}

function first(events: LoreEvent[], tagName: string): any | undefined {
  return events.find(e => e.tagName === tagName)?.data;
}

function baseName(path: string): string {
  return path.split('/').pop() || path;
}

/** Lore stores times in milliseconds; repositories from older versions hold seconds. */
function toMillis(value: unknown): number {
  const n = Number(value) || 0;
  return n > 0 && n < 1e11 ? n * 1000 : n;
}

export function formatLoreTime(time: number): string {
  return time ? new Date(time).toLocaleString() : '';
}

/** Servers without authentication record this instead of a name. */
function userName(id: unknown): string {
  return typeof id === 'string' && id !== '<unknown>' ? id : '';
}

// --- Status ---

function fileChange(data: any, section: LoreChangeSection): LoreFileChange {
  const { code, change } = actionOf(data.action);
  const isDir = data.type === 'directory';
  return {
    path: isDir && !data.path.endsWith('/') ? `${data.path}/` : data.path,
    from: data.fromPath || undefined,
    change,
    code,
    section,
    conflicted: section === 'conflict' || undefined,
  };
}

export function toStatus(events: LoreEvent[]): LoreStatus {
  const r = first(events, 'repositoryStatusRevision');
  if (!r) throw new Error('Lore reported no repository status.');

  const staged: LoreFileChange[] = [];
  const unstaged: LoreFileChange[] = [];
  const conflicted: LoreFileChange[] = [];
  let anyMerged = false;
  for (const f of all(events, 'repositoryStatusFile')) {
    if (f.flagMerged || f.flagConflict) anyMerged = true;
    if (f.flagStaged && f.flagConflictUnresolved) conflicted.push(fileChange(f, 'conflict'));
    else if (f.flagStaged) staged.push(fileChange(f, 'staged'));
    else unstaged.push(fileChange(f, f.action === 'add' ? 'untracked' : 'unstaged'));
  }
  // Staging a move whose destination was already scanned also reports the destination as deleted.
  const movedTo = new Set(staged.filter(f => f.from).map(f => f.path));
  const phantom = staged.filter(f => f.code === 'D' && movedTo.has(f.path));
  phantom.forEach(f => staged.splice(staged.indexOf(f), 1));
  const byPath = (a: LoreFileChange, b: LoreFileChange) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  [staged, unstaged, conflicted].forEach(list => list.sort(byPath));

  let syncState: LoreSyncState;
  if (!r.remoteAvailable) syncState = 'offline';
  else if (r.remoteUnauthenticated || !r.remoteAuthorized) syncState = 'unauthorized';
  else if (!r.remoteBranchExist) syncState = 'no-remote';
  else if (r.isLocalAhead && r.isRemoteAhead) syncState = 'diverged';
  else syncState = r.isLocalAhead ? 'ahead' : r.isRemoteAhead ? 'behind' : 'in-sync';

  const gap = Math.abs(r.revisionLocalNumber - r.revisionRemoteNumber);
  const pending = !isZero(r.revisionStaged) && r.revisionStaged !== r.revision && (!isZero(r.revisionMerged) || anyMerged);

  return {
    repositoryId: r.repository,
    branch: r.branchName,
    branchId: r.branch,
    local: { number: r.revisionNumber, signature: r.revision },
    latest: { number: r.revisionLocalNumber, signature: r.revisionLocal },
    remote: { number: r.revisionRemoteNumber, signature: r.revisionRemote },
    syncState,
    ahead: syncState === 'ahead' || syncState === 'diverged' ? Math.max(1, gap) : 0,
    behind: syncState === 'behind' || syncState === 'diverged' ? Math.max(1, gap) : 0,
    staged,
    unstaged,
    conflicted,
    merge: pending
      ? { inProgress: true, operation: 'merge', incoming: isZero(r.revisionMerged) ? undefined : r.revisionMerged }
      : undefined,
    clean: !staged.length && !unstaged.length && !conflicted.length,
  };
}

// --- Revisions ---

/** Pair each `entryTag` event with the `metadata` events that follow it. */
function withMetadata(events: LoreEvent[], entryTag: string): Array<{ data: any; meta: Record<string, any> }> {
  const out: Array<{ data: any; meta: Record<string, any> }> = [];
  let current: { data: any; meta: Record<string, any> } | null = null;
  for (const e of events) {
    if (e.tagName === entryTag) {
      current = { data: e.data, meta: {} };
      out.push(current);
    } else if (e.tagName === 'metadata' && current) {
      current.meta[e.data.key] = e.data.value?.data;
    }
  }
  return out;
}

function toRevision(data: any, meta: Record<string, any>, branchName: BranchNamer): LoreRevision {
  const listed: string[] = Array.isArray(data.parent) ? data.parent : [data.parent, data.parentOther];
  const parents = listed.filter(p => !isZero(p));
  const time = toMillis(meta.timestamp);
  const branch = meta.branch ?? data.branch;
  const target = branch ? branchName(branch) : '';
  return {
    number: data.revisionNumber,
    signature: data.revision,
    parent: parents[0],
    parents,
    branch: target,
    time,
    date: formatLoreTime(time),
    author: userName(meta['created-by']) || userName(meta['merged-by']) || userName(meta['committed-by']),
    // Lore gives the merges it makes itself, such as in a sync, no message.
    message: meta.message || (parents.length > 1 ? `Merge ${parents[1].slice(0, 8)} into ${target}` : ''),
  };
}

export function toHistory(events: LoreEvent[], branchName: BranchNamer = sameId): LoreRevision[] {
  return withMetadata(events, 'revisionHistoryEntry').map(({ data, meta }) => toRevision(data, meta, branchName));
}

export function toCommitResult(events: LoreEvent[], branchName: BranchNamer = sameId): LoreCommitResult | null {
  // A commit that includes links reports one revision per repository; the last is this one's.
  const entry = withMetadata(events, 'revisionCommitRevision').pop();
  if (!entry) return null;
  const s = first(events, 'revisionCommitStats');
  return {
    revision: toRevision(entry.data, entry.meta, branchName),
    stats: s && {
      added: s.files?.added ?? 0,
      modified: s.files?.modified ?? 0,
      deleted: s.files?.deleted ?? 0,
      moved: s.files?.moved ?? 0,
      fileBytes: s.files?.fileBytes ?? 0,
      deduplicatedBytes: s.fragments?.deduplicatedContentBytes ?? 0,
    },
  };
}

export function toRevisionDetail(events: LoreEvent[], branchName: BranchNamer = sameId): LoreRevisionDetail | null {
  const [entry] = withMetadata(events, 'revisionInfo');
  if (!entry) return null;
  const files = all(events, 'revisionInfoDelta')
    .filter(d => d.flagFile) // folders are implied by their files
    .map(d => fileChange(d, 'staged'));
  return { revision: toRevision(entry.data, entry.meta, branchName), files };
}

export function toFileHistory(events: LoreEvent[]): LoreFileHistoryEntry[] {
  return withMetadata(events, 'fileHistory').map(({ data, meta }) => {
    const rev = toRevision(data, meta, sameId);
    return {
      path: data.path,
      change: actionOf(data.action).code,
      number: rev.number,
      signature: rev.signature,
      time: rev.time,
      date: rev.date,
      author: rev.author,
      message: rev.message,
    };
  });
}

export function toBlame(events: LoreEvent[]): LoreBlameRange[] {
  // Ranges arrive as Lore resolves them, not in line order.
  return all(events, 'fileAudit').map(d => ({
    first: d.lineFirst,
    last: d.lineLast,
    revision: isZero(d.revision) ? null : d.revision,
    outcome: d.outcome,
  })).sort((a, b) => a.first - b.first);
}

export function toFoundRevisions(events: LoreEvent[]): string[] {
  return all(events, 'revisionFind').map(d => d.signature);
}

export function toBisectStep(events: LoreEvent[]): LoreBisectStep {
  const b = first(events, 'revisionBisect');
  if (!b) return { complete: false };
  const target = `@${b.targetRevisionNumber}`;
  if (b.done) return { complete: true, culprit: target };
  return {
    complete: false,
    midpoint: { number: b.targetRevisionNumber, signature: '' },
    ifContains: { start: `@${b.startRevisionNumber}`, end: target },
    ifClean: { start: target, end: `@${b.endRevisionNumber}` },
  };
}

// --- Diffs ---

export function toDiff(events: LoreEvent[]): LoreFileDiff[] {
  return all(events, 'fileDiff').map(d => {
    const patch: string = d.patch ?? '';
    const from = patch.match(/^move from (.*)$/m)?.[1];
    const start = patch.search(/^@@/m);
    return {
      path: d.path,
      from: from && from !== d.path ? from : undefined,
      change: actionOf(d.action).change,
      hunks: start >= 0 ? patch.slice(start) : '',
      binary: /^Binary files differ/m.test(patch) || undefined,
    };
  });
}

/** Join file diffs into git-style unified diff text, which is what diff2html renders. */
export function diffToText(files: LoreFileDiff[]): string {
  return files
    .filter(f => !f.binary && (f.hunks.trim() || f.from))
    .map(f => {
      const old = f.from ?? f.path;
      let header = `diff --git a/${old} b/${f.path}\n`;
      if (f.from) header += `rename from ${f.from}\nrename to ${f.path}\n`;
      if (f.change === 'added') header += 'new file mode 100644\n';
      if (f.change === 'deleted') header += 'deleted file mode 100644\n';
      if (f.hunks.trim()) {
        header += `--- ${f.change === 'added' ? '/dev/null' : `a/${old}`}\n`;
        header += `+++ ${f.change === 'deleted' ? '/dev/null' : `b/${f.path}`}\n`;
      }
      return header + f.hunks;
    })
    .join('\n');
}

// --- Branches ---

export function toBranches(events: LoreEvent[]): LoreBranchRef[] {
  return all(events, 'branchListEntry').map(b => ({ name: b.name, id: b.id, current: !!b.isCurrent }));
}

export function toBranchCreate(events: LoreEvent[], name: string): LoreBranchOpResult {
  const b = first(events, 'branchCreate');
  return { branch: b?.name ?? name, signature: b?.latest };
}

export function toBranchSwitch(events: LoreEvent[], name: string): LoreBranchOpResult {
  const b = first(events, 'branchSwitchEnd')?.branch;
  return { branch: b?.name ?? name, signature: b?.revision };
}

export function toBranchDiff(events: LoreEvent[], target: string, source: string): LoreBranchDiff {
  const head = first(events, 'branchDiffBegin');
  const files = all(events, 'branchDiffChange').map(d => fileChange(d.change, 'unstaged'));
  for (const d of all(events, 'branchDiffConflict')) files.push(fileChange(d.sourceChange, 'conflict'));
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    sourceBranch: source,
    targetBranch: target,
    sourceRevision: head?.sourceRevision,
    targetRevision: head?.targetRevision,
    baseRevision: isZero(head?.baseRevision) ? undefined : head.baseRevision,
    files,
  };
}

/** The outcome of a merge, revert or cherry-pick. Conflicted paths are read from the status. */
export function toMergeResult(events: LoreEvent[]): LoreMergeResult {
  const end = events.find(e => /^(branchMerge|revert|cherryPick)StartEnd$/.test(e.tagName))?.data;
  const commit = first(events, 'revisionCommitRevision');
  return {
    conflicted: [],
    committed: !!commit,
    hasConflicts: !!end?.hasConflicts,
    revision: commit && { number: commit.revisionNumber, signature: commit.revision },
  };
}

// --- Push / sync ---

export function toPushResult(events: LoreEvent[], branch: string): LorePushResult {
  // Linked repositories and layers are pushed too; report on this repository.
  const push = all(events, 'branchPush').find(d => !d.flagLink && !d.flagLayer);
  const end = all(events, 'branchPushRevisionPushEnd').find(d => !push || d.repository === push.repository);
  return {
    branch: push?.branchName || branch,
    revisions: !push || push.flagAlreadyPushed ? 0 : Math.max(1, push.localHistory ?? 1),
    head: end && { number: end.newRemoteRevisionNumber, signature: end.newRemoteRevision },
    bytes: all(events, 'branchPushFragmentEnd').reduce((sum, d) => sum + (d.bytesTransferred ?? 0), 0),
  };
}

export function toSyncResult(events: LoreEvent[]): LoreSyncResult {
  const target = first(events, 'revisionSyncTarget');
  const synced = first(events, 'revisionSyncRevision');
  const merge = first(events, 'branchMergeStartEnd');
  let to: LoreRevisionRef | undefined;
  if (synced) to = { number: synced.revisionNumber, signature: synced.revision };
  else if (target) to = { number: target.targetRevisionNumber, signature: target.targetRevision };
  return {
    upToDate: !!target && target.sourceRevision === target.targetRevision,
    branch: target?.branchName ?? '',
    toRevision: to,
    merged: !!(synced?.flagMerge || merge),
    hasConflicts: !!(synced?.flagConflict || merge?.hasConflicts),
  };
}

// --- Locks, links, layers ---

export function toLocks(events: LoreEvent[]): LoreLock[] {
  return all(events, 'lockFileQuery').map(d => ({
    path: d.path,
    owner: d.owner,
    branch: d.branch,
    lockedAt: toMillis(d.lockedAt) || undefined,
  }));
}

export function toLinks(events: LoreEvent[]): LoreLink[] {
  return all(events, 'linkEntry').map(d => ({
    id: d.link,
    linkPath: d.linkPath,
    sourcePath: d.sourcePath || '/',
    branch: d.branchName || undefined,
    tracking: !!d.tracking,
    revision: isZero(d.revision) ? undefined : d.revision,
  }));
}

export function toLayers(events: LoreEvent[]): LoreLayer[] {
  return all(events, 'layerEntry').map(d => ({
    repository: d.sourceRepository,
    revision: d.revision,
    targetPath: d.targetPath,
    sourcePath: d.sourcePath || '/',
    metadata: d.metadata || undefined,
  }));
}

/** Users the server resolved, as ID → name. */
export function toUsers(events: LoreEvent[]): Map<string, string> {
  return new Map(all(events, 'authUserInfo').map(d => [d.id, d.name || d.id]));
}

export function toUnmergeable(events: LoreEvent[]): LoreUnmergeable[] {
  return all(events, 'fileUnmergeable').map(d => ({ path: d.path, unmergeable: !!d.unmergeable, source: d.source }));
}

// --- Files and metadata ---

export function toTree(events: LoreEvent[]): LoreTreeNode[] {
  return all(events, 'repositoryStateDumpNode')
    .map(d => {
      const path = String(d.name).replace(/\/+$/, '');
      return { path, name: baseName(path), isDir: String(d.name).endsWith('/'), size: d.size ?? 0 };
    })
    .filter(n => n.path);
}

export function toFileInfo(events: LoreEvent[]): LoreFileInfo | null {
  const d = first(events, 'fileInfo');
  if (!d) return null;
  const status = d.flagConflict ? '!' : d.flagAdded ? 'A' : d.flagDeleted ? 'D' : d.flagModified ? 'M' : '-';
  return {
    path: d.path,
    type: d.isDir ? 'directory' : 'file',
    size: d.size || d.localSize || 0,
    hash: isZero(d.hash) ? undefined : d.hash,
    status,
  };
}

function metadataText(key: string, value: any): string {
  switch (value?.tagName) {
    case 'numeric':
      return key === 'timestamp' || key === 'created' ? formatLoreTime(toMillis(value.data)) : String(value.data);
    case 'binary':
      return Buffer.from(String(value.data ?? ''), 'base64').toString('hex');
    default:
      return String(value?.data ?? '');
  }
}

export function toMetadata(events: LoreEvent[]): LoreMetadataEntry[] {
  return all(events, 'metadata').map(d => ({ key: d.key, value: metadataText(d.key, d.value) }));
}

export function toDependencies(events: LoreEvent[]): string[] {
  return [...new Set(all(events, 'fileDependencyListEntry').map(d => String(d.path)))];
}

// --- Repositories, stores, instances ---

export function toRemoteRepos(events: LoreEvent[]): LoreRemoteRepo[] {
  return all(events, 'repositoryListEntry')
    .map(d => ({ name: d.name, id: d.id }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function toSharedStoreInfo(events: LoreEvent[]): LoreSharedStoreInfo {
  const d = first(events, 'sharedStoreInfo');
  return {
    useAutomatically: !!d?.useAutomatically,
    stores: (d?.remoteUrls ?? []).map((remoteUrl: string, i: number) => ({
      remoteUrl,
      path: d.paths?.[i] ?? '',
      exists: !!d.exists?.[i],
    })),
  };
}

export function toInstances(events: LoreEvent[]): LoreInstance[] {
  return all(events, 'repositoryInstance').map(d => ({
    path: d.path,
    branch: d.branchName,
    revision: d.revision,
    stale: !!d.stale,
  }));
}

/** A repository notification, or null for the events that only frame the subscription. */
export function toNotification(event: LoreEvent, time: number): LoreNotification | null {
  if (!/^notification(Branch|Resource|Repository)/.test(event.tagName)) return null;
  const d = event.data;
  return {
    type: event.tagName,
    time,
    user: userName(d.userId) || undefined,
    branch: d.branch,
    revisionNumber: d.revisionNumber,
    paths: d.paths,
  };
}

/** Progress of a clone, from one of its events. Null when the event says nothing about it. */
export function toCloneProgress(event: LoreEvent): { stage: string; percent: number } | null {
  if (event.tagName !== 'repositoryCloneProgress' && event.tagName !== 'repositoryCloneEnd') return null;
  const c = event.data.count;
  if (!c?.fileCount) return { stage: 'Reading the repository…', percent: 0 };
  // Lore finds the files while it's fetching them, so the total grows until discovery is done.
  const total = c.discoveryComplete ? String(c.fileCount) : `${c.fileCount}+`;
  const percent = c.bytesTotal ? (c.bytesTransferred / c.bytesTotal) * 100 : (c.fileComplete / c.fileCount) * 100;
  return {
    stage: `Fetching files: ${c.fileComplete} of ${total}`,
    percent: c.discoveryComplete ? Math.min(100, Math.round(percent)) : 0,
  };
}
