import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { ipcRenderer } from 'electron';
import { useLore } from '../hooks/useLore';
import { useAlert } from '../contexts/AlertContext';
import {
  LoreFileChange, LoreTreeNode, LoreFileInfo, LoreFileHistoryEntry, LoreStash, LoreStashFile, StashInput, LoreBisectStep,
  LoreMetadataEntry, LoreUnmergeable, LoreCommitResult, LoreMergeResult, LORE_MIN_VERSION, ZERO_SIGNATURE, diffToText,
} from '../lore';
import LoreDiffView from './LoreDiffView';
import LoreMergeResolver from './LoreMergeResolver';
import LoreRevisionGraph from './LoreRevisionGraph';
import LoreRepositoryTree from './LoreRepositoryTree';
import LoreChangeTree from './LoreChangeTree';
import LoreMediaView, { LoreMediaKind } from './LoreMediaView';
import { mediaType } from '../utils/media';
import LoreContextMenu, { LoreMenuItem } from './LoreContextMenu';
import LoreStashDialog from './LoreStashDialog';
import LoreApplyStashDialog from './LoreApplyStashDialog';
import MetadataDialog from './MetadataDialog';
import DependenciesDialog from './DependenciesDialog';
import LoreBlameView from './LoreBlameView';
import LoreActivityDialog from './LoreActivityDialog';
import LoreLoginDialog from './LoreLoginDialog';
import { showInExplorer, openInEditor, openInConsole } from '../utils/osActions';
import { clipboard } from '../utils/clipboard';
import './LoreRepositoryView.css';
import './Toolbar.css';

interface LoreRepositoryViewProps {
  repoPath: string;
  isActiveTab: boolean;
  onTabStatusChange?: (status: { ahead: number; behind: number } | null) => void;
  refreshSignal?: number;
  /** Open another working copy in its own tab. */
  onOpenRepository?: (repoPath: string) => void;
}

const CODE_COLORS: Record<string, string> = {
  A: 'var(--success-color)',
  M: 'var(--accent-color)',
  D: 'var(--danger-color)',
  R: 'var(--warning-color)',
  C: 'var(--success-color)',
};

// Intrinsic keys returned by `metadata get` that aren't user-editable attributes.
const BRANCH_SYSTEM_KEYS = new Set(['id', 'name', 'category', 'creator', 'created', 'protect', 'archived', 'restored', 'scope']);
const REVISION_SYSTEM_KEYS = new Set(['branch', 'timestamp', 'message', 'created-by', 'committed-by', 'merged-by', 'cherry-picked-from', 'reverted-from']);
const REPO_SYSTEM_KEYS = new Set(['name', 'description', 'default-branch', 'default-branch-name', 'creator', 'created', 'unmergeable']);

function changeColor(code: string): string {
  return CODE_COLORS[code[0]?.toUpperCase()] || 'var(--text-secondary)';
}

/** Media the Lore view can preview. Markdown, tables and notebooks stay text here. */
function mediaMime(path: string): { kind: LoreMediaKind; mime: string } | null {
  const media = mediaType(path);
  if (!media || media.kind === 'markdown' || media.kind === 'table' || media.kind === 'notebook')
    return null;
  return { kind: media.kind, mime: media.mime };
}
function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** What a commit contained, e.g. "Committed revision 5: 2 modified, 1 added · 1.2 MB (1.0 MB already stored)". */
function commitSummary({ revision, stats }: LoreCommitResult): string {
  const text = `Committed revision ${revision.number}`;
  if (!stats) return text;
  const counts = ([['modified', stats.modified], ['added', stats.added], ['deleted', stats.deleted], ['moved', stats.moved]] as const)
    .filter(([, n]) => n > 0).map(([label, n]) => `${n} ${label}`).join(', ');
  const stored = stats.deduplicatedBytes > 0 ? ` (${formatBytes(stats.deduplicatedBytes)} already stored)` : '';
  return `${text}${counts ? `: ${counts}` : ''}${stats.fileBytes ? ` · ${formatBytes(stats.fileBytes)}${stored}` : ''}`;
}

const OPERATION_LABELS = { merge: 'Merging', revert: 'Reverting', 'cherry-pick': 'Cherry-picking' };
const SYNC_LABELS = {
  'in-sync': 'in sync', ahead: 'ahead', behind: 'behind', diverged: 'diverged', 'no-remote': 'not pushed',
  offline: 'server unreachable', unauthorized: 'not logged in',
};

/**
 * Lore repository panel. Presents Lore's own model (numbered revisions, staged/unstaged split,
 * sync-to-remote state, branches, file locks) but reuses the git RepositoryView chrome
 * (toolbar, resizable sidebar, content viewer) so Lore tabs feel consistent with git tabs.
 */
function LoreRepositoryView({ repoPath, isActiveTab, onTabStatusChange, refreshSignal = 0, onOpenRepository }: LoreRepositoryViewProps) {
  const { showAlert, showConfirm, showPrompt } = useAlert();
  const { client, status, history, branches, locks, links, layers, graph, tree, stashStore, stashes, view, activity, live, outdatedVersion, isLoading, error, commandState, refresh } = useLore({
    repoPath,
    isActive: isActiveTab,
    onError: (err) => showAlert(err.message, 'Lore error'),
  });

  const lockList = locks ?? [];
  const lockedPaths = new Set(lockList.map(l => l.path));

  const [commitMessage, setCommitMessage] = useState('');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffText, setDiffText] = useState<string>('');
  const [diffBinary, setDiffBinary] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  // What the diff pane shows; the text is loaded by an effect. A moved file needs both its paths.
  const [diffRequest, setDiffRequest] = useState<{ paths: string[]; source?: string; target?: string } | null>(null);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [working, setWorking] = useState(false);
  const [showNewBranch, setShowNewBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [editingView, setEditingView] = useState(false);
  const [viewDraft, setViewDraft] = useState('');
  const [revDetail, setRevDetail] = useState<import('../lore').LoreRevisionDetail | null>(null);
  const [showAddLink, setShowAddLink] = useState(false);
  const [linkForm, setLinkForm] = useState({ path: '', url: '', src: '/' });
  const [showAddLayer, setShowAddLayer] = useState(false);
  const [layerForm, setLayerForm] = useState({ path: '', repo: '', src: '/', meta: '' });
  const [bisectStart, setBisectStart] = useState('');
  const [bisectEnd, setBisectEnd] = useState('');
  const [bisect, setBisect] = useState<LoreBisectStep | null>(null);
  const [branchDiff, setBranchDiff] = useState<import('../lore').LoreBranchDiff | null>(null);
  const [lastCommit, setLastCommit] = useState<string | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  // Whether the changed files can be merged, by path (see the lock notice in the Changes view).
  const [mergeability, setMergeability] = useState<Map<string, LoreUnmergeable>>(new Map());
  const [metaEditor, setMetaEditor] = useState<{
    title: string; subtitle?: string; entries: LoreMetadataEntry[]; readOnlyEntries: LoreMetadataEntry[];
    readOnly: boolean; onSave?: (pairs: [string, string][]) => Promise<void>;
  } | null>(null);
  const [depsPath, setDepsPath] = useState<string | null>(null);
  const [resolvingPath, setResolvingPath] = useState<string | null>(null);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const anchorRef = useRef<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: LoreMenuItem[] } | null>(null);
  const [stashDialog, setStashDialog] = useState<{ files: StashInput[]; selectedOnly: boolean } | null>(null);
  const [applyStashTarget, setApplyStashTarget] = useState<LoreStash | null>(null);
  const [selectedStash, setSelectedStash] = useState<LoreStash | null>(null);
  const [stashFile, setStashFile] = useState<{ file: LoreStashFile; kind: LoreMediaKind | 'text' | 'binary'; content?: string; url?: string } | null>(null);
  // Default to the Lore-centric repository tree; Changes (commit flow) and Graph are toggles.
  const [viewMode, setViewMode] = useState<'changes' | 'files' | 'graph'>('files');
  const [treeFile, setTreeFile] = useState<LoreTreeNode | null>(null);
  const [fileInfo, setFileInfo] = useState<LoreFileInfo | null>(null);
  const [fileHist, setFileHist] = useState<LoreFileHistoryEntry[]>([]);
  const [fileBinary, setFileBinary] = useState<boolean>(false);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState<boolean>(false);
  const [showBlame, setShowBlame] = useState<boolean>(false);
  // Media (image/audio) preview & diff for the selected file (used in both Files and Changes views).
  const [mediaKind, setMediaKind] = useState<LoreMediaKind | null>(null);
  const [mediaNewUrl, setMediaNewUrl] = useState<string | null>(null);
  const [mediaOldUrl, setMediaOldUrl] = useState<string | null>(null);
  // Revisions the media came from (null = working tree), for reading files a model refers to.
  const [mediaRevs, setMediaRevs] = useState<{ new: string | null; old: string | null }>({ new: null, old: null });
  const [mediaLoadingOld, setMediaLoadingOld] = useState<boolean>(false);
  // Files view shows the file content by default; clicking a history revision shows its diff.
  const [historyDiff, setHistoryDiff] = useState<boolean>(false);
  const [treeNodes, setTreeNodes] = useState<LoreTreeNode[]>([]);
  const [loadedDirs, setLoadedDirs] = useState<Set<string>>(new Set());

  // Each refresh brings the top level. Folders loaded before are loaded again too, since the
  // tree view keeps them open.
  const loadedDirsRef = useRef(loadedDirs);
  loadedDirsRef.current = loadedDirs;
  useEffect(() => {
    const dirs = [...loadedDirsRef.current];
    if (!client || !dirs.length) { setTreeNodes(tree); return; }
    let cancelled = false;
    (async () => {
      const nodes = new Map(tree.map(n => [n.path, n]));
      const loaded = new Set<string>();
      for (let i = 0; i < dirs.length && !cancelled; i += 4) {
        await Promise.all(dirs.slice(i, i + 4).map(async (dir) => {
          const children = await client.tree(dir, 2).catch(() => null); // gone at this revision
          if (!children) return;
          loaded.add(dir);
          for (const n of children) if (!nodes.has(n.path)) nodes.set(n.path, n);
        }));
      }
      if (cancelled) return;
      setTreeNodes([...nodes.values()]);
      setLoadedDirs(loaded);
    })();
    return () => { cancelled = true; };
  }, [client, tree]);

  const lockOwners = new Map(lockList.map(l => [l.path, l.owner]));
  const statusByPath = new Map<string, string>();
  status?.unstaged.forEach(f => statusByPath.set(f.path, f.code));
  status?.staged.forEach(f => statusByPath.set(f.path, f.code));
  status?.conflicted.forEach(f => statusByPath.set(f.path, '!'));

  // File nodes that exist in the repo tree but aren't materialized on disk (sparse/bare clone).
  // Recomputed as the lazy tree grows; cheap synchronous fs.existsSync per file node.
  const unfetchedPaths = useMemo(() => {
    const s = new Set<string>();
    if (client) for (const n of treeNodes) if (!n.isDir && !client.isFetched(n.path)) s.add(n.path);
    return s;
  }, [client, treeNodes]);
  const [leftWidth, setLeftWidth] = useState<number>(28);
  const draggingSplitter = useRef(false);
  // Width (%) of the changes/tree column within the content viewer; the detail/diff column fills
  // the rest. Resizable via the splitter between them.
  const [contentLeftWidth, setContentLeftWidth] = useState<number>(48);
  const draggingContent = useRef(false);

  const busy = isLoading || working;
  const repoName = repoPath.split(/[\\/]/).filter(Boolean).pop() || repoPath;
  const ahead = status?.ahead ?? 0;
  const behind = status?.behind ?? 0;
  // Synced to an older revision than the branch's latest.
  const onOldRevision = !!status && status.local.signature !== status.latest.signature;

  // Report ahead/behind to the tab indicator.
  const prevTabStatus = useRef<string>('');
  useEffect(() => {
    if (!onTabStatusChange) return;
    if (!status) { onTabStatusChange(null); return; }
    const key = `${ahead}/${behind}`;
    if (key !== prevTabStatus.current) {
      prevTabStatus.current = key;
      onTabStatusChange(ahead || behind ? { ahead, behind } : null);
    }
  }, [status, ahead, behind, onTabStatusChange]);

  // Reload when the parent bumps the refresh signal.
  const prevRefresh = useRef(refreshSignal);
  useEffect(() => {
    if (refreshSignal !== prevRefresh.current) {
      prevRefresh.current = refreshSignal;
      refresh();
    }
  }, [refreshSignal, refresh]);

  // Sidebar splitter drag. preventDefault on mousedown stops the browser from starting a text
  // selection, and user-select:none on the body keeps a drag from selecting content underneath.
  const onSplitterDown = (e: React.MouseEvent) => {
    e.preventDefault();
    draggingSplitter.current = true;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };
  const onMouseMove = (e: React.MouseEvent) => {
    if (!draggingSplitter.current) return;
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setLeftWidth(Math.min(60, Math.max(15, pct)));
  };
  const onMouseUp = () => {
    if (!draggingSplitter.current) return;
    draggingSplitter.current = false;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  };

  // Splitter between the content column (changes/tree) and the detail/diff column.
  const onContentSplitterDown = (e: React.MouseEvent) => {
    e.preventDefault();
    draggingContent.current = true;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
  };
  const onContentMouseMove = (e: React.MouseEvent) => {
    if (!draggingContent.current) return;
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setContentLeftWidth(Math.min(80, Math.max(15, pct)));
  };
  const onContentMouseUp = () => {
    if (!draggingContent.current) return;
    draggingContent.current = false;
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
  };

  // `scan` defaults true (safe): operations that touch the working tree need a fresh fs walk.
  // Pass `{ scan: false }` for actions that can't change file state (lock, push, metadata, …) to
  // skip the `status --scan` filesystem walk + dirty-flag persistence on the follow-up refresh.
  const runAction = useCallback(async (fn: () => Promise<void>, opts?: { scan?: boolean }) => {
    setWorking(true);
    try {
      await fn();
      await refresh(opts);
    } catch (err) {
      showAlert(errorText(err), 'Lore error');
    } finally {
      setWorking(false);
    }
  }, [refresh, showAlert]);

  // Shared opts for non-working-tree-mutating actions (locks, push, metadata, protect, gc, …).
  const NO_SCAN = { scan: false } as const;

  useEffect(() => {
    if (!client || !diffRequest) return;
    let cancelled = false;
    setDiffLoading(true);
    client.diff(diffRequest.paths, diffRequest.source, diffRequest.target, { ignoreWhitespace })
      .then(
        (files) => { if (!cancelled) { setDiffText(diffToText(files)); setDiffBinary(files.some(f => f.binary)); } },
        (err) => { if (!cancelled) { setDiffText(''); showAlert(errorText(err), 'Lore diff error'); } },
      )
      .finally(() => { if (!cancelled) setDiffLoading(false); });
    return () => { cancelled = true; setDiffLoading(false); };
  }, [client, diffRequest, ignoreWhitespace, showAlert]);

  // Files someone else could also be changing. New files can't clash with anyone's edits.
  const editedPaths = useMemo(() => status
    ? [...new Set([...status.unstaged, ...status.staged].filter(f => f.code !== 'A' && !f.path.endsWith('/')).map(f => f.from ?? f.path))].sort()
    : [], [status]);
  const editedKey = editedPaths.join('\n');
  useEffect(() => {
    if (!client || !editedKey) { setMergeability(new Map()); return; }
    let cancelled = false;
    client.unmergeable(editedKey.split('\n')).then(
      (list) => { if (!cancelled) setMergeability(new Map(list.map(u => [u.path, u]))); },
      () => { if (!cancelled) setMergeability(new Map()); },
    );
    return () => { cancelled = true; };
  }, [client, editedKey]);
  const unmergeableEdits = editedPaths.filter(p => mergeability.get(p)?.unmergeable);
  const unmergeablePaths = new Set(unmergeableEdits);
  const lockByPath = new Map(lockList.map(l => [l.path, l]));
  // Without an answer from the server there's nothing to say about locks.
  const needLock = locks ? unmergeableEdits.filter(p => !lockByPath.has(p)) : [];
  const lockedByOthers = unmergeableEdits.filter(p => lockByPath.get(p)?.mine === false);

  const clearMedia = () => { setMediaKind(null); setMediaNewUrl(null); setMediaOldUrl(null); };

  const readMediaFile = useCallback(async (path: string, side: 'new' | 'old'): Promise<Buffer | null> => {
    const rev = mediaRevs[side];
    const b64 = rev === null ? client!.readWorkingFileBase64(path) : await client!.readFileAtRevisionBase64(path, rev);
    return b64 === null ? null : Buffer.from(b64, 'base64');
  }, [client, mediaRevs]);

  const onSelectFilePath = useCallback(async (filePath: string) => {
    setRevDetail(null);
    setSelectedStash(null);
    setSelectedPath(filePath);
    setHistoryDiff(false);
    setDiffRequest(null);
    setDiffText('');
    clearMedia();
    const change = [...(status?.staged ?? []), ...(status?.unstaged ?? []), ...(status?.conflicted ?? [])].find(f => f.path === filePath);
    const media = mediaMime(filePath);
    if (media) {
      // Working tree (new) vs the current committed revision (old) — an image/audio diff.
      setMediaKind(media.kind);
      setMediaRevs({ new: null, old: status?.local.signature ?? null });
      const b64 = client!.readWorkingFileBase64(filePath);
      setMediaNewUrl(b64 ? `data:${media.mime};base64,${b64}` : null);
      if (status?.local.number) {
        setMediaLoadingOld(true);
        try {
          const oldB64 = await client!.readFileAtRevisionBase64(change?.from ?? filePath, status.local.signature);
          setMediaOldUrl(oldB64 ? `data:${media.mime};base64,${oldB64}` : null);
        } finally { setMediaLoadingOld(false); }
      }
      return;
    }
    setDiffRequest({ paths: change?.from ? [change.from, filePath] : [filePath] });
  }, [client, status]);
  const onSelectFile = useCallback((file: LoreFileChange) => onSelectFilePath(file.path), [onSelectFilePath]);

  const doIgnore = (p: string, isDir: boolean) => runAction(async () => { client!.ignorePath(p, isDir); });
  const doIgnorePattern = async () => {
    const pattern = await showPrompt('Pattern to add to .loreignore. Start it with / to match from the repository root only.', { title: 'Ignore Pattern', placeholder: '*.log' });
    if (pattern?.trim()) runAction(async () => { client!.addToIgnore(pattern.trim()); });
  };
  const absPath = (rel: string) => `${repoPath.replace(/[\\/]+$/, '')}/${rel}`;

  // --- multi-selection (Ctrl/Cmd toggle, Shift range) over the changed-files lists ---
  const onRowClick = useCallback((e: React.MouseEvent, path: string, ordered: string[]) => {
    if (e.ctrlKey || e.metaKey) {
      setSelection(prev => { const n = new Set(prev); n.has(path) ? n.delete(path) : n.add(path); return n; });
      anchorRef.current = path;
    } else if (e.shiftKey && anchorRef.current) {
      const a = ordered.indexOf(anchorRef.current), b = ordered.indexOf(path);
      if (a >= 0 && b >= 0) { const lo = Math.min(a, b), hi = Math.max(a, b); setSelection(new Set(ordered.slice(lo, hi + 1))); }
    } else {
      setSelection(new Set([path]));
      anchorRef.current = path;
      onSelectFilePath(path);
    }
  }, [selection, onSelectFilePath]);

  const doDeleteMany = (paths: string[]) => runAction(async () => {
    const ok = await showConfirm(`Delete ${paths.length} file(s) from the working tree? This removes ${paths.length === 1 ? 'it' : 'them'} from disk.`, 'Delete file');
    if (!ok) return;
    paths.forEach(p => client!.deleteWorkingFile(p));
  });

  // Lore doesn't detect moves made outside it. A deleted and an added file selected together can be
  // recorded as one, which keeps the file's history.
  const moveOf = (paths: string[]) => {
    if (paths.length !== 2) return null;
    const files = paths.map(p => status?.unstaged.find(f => f.path === p));
    const from = files.find(f => f?.code === 'D')?.path, to = files.find(f => f?.code === 'A')?.path;
    return from && to ? { from, to } : null;
  };

  // Context menu for a changed-file (or its folder) row.
  const onChangeContextMenu = useCallback((e: React.MouseEvent, path: string, isDir: boolean, staged: boolean) => {
    e.preventDefault();
    if (!isDir && !selection.has(path)) { setSelection(new Set([path])); anchorRef.current = path; onSelectFilePath(path); }
    const targets = isDir ? [path] : ((selection.has(path) && selection.size > 1) ? Array.from(selection) : [path]);
    const ext = path.includes('.') ? path.split('.').pop() : '';
    const items: LoreMenuItem[] = [
      { label: 'Show in File Explorer', onClick: () => showInExplorer(absPath(path)) },
      { label: 'Open in Editor', onClick: () => openInEditor(absPath(path)) },
      { label: 'Copy Path', onClick: () => clipboard.writeText(path) },
      { label: 'Copy Full Path', onClick: () => clipboard.writeText(absPath(path)) },
      { separator: true },
    ];
    if (isDir) {
      items.push({ label: 'Ignore folder', onClick: () => doIgnore(path, true) });
    } else {
      const n = targets.length > 1 ? ` (${targets.length})` : '';
      const moved = staged ? null : moveOf(targets);
      items.push({ label: `${staged ? 'Unstage' : 'Stage'}${n}`, onClick: () => runAction(async () => { staged ? await client!.unstage(targets) : await client!.stage(targets); }) });
      items.push({ label: 'Lock', onClick: () => runAction(async () => { await client!.lockAcquire(targets); }, NO_SCAN) });
      items.push({ label: 'Unlock', onClick: () => runAction(async () => { await client!.lockRelease(targets); }, NO_SCAN) });
      if (moved) items.push({ label: 'Stage as Move', onClick: () => runAction(async () => { await client!.stageMove(moved.from, moved.to); }) });
      if (!staged) items.push({ label: `Discard${n}`, onClick: () => runAction(async () => { await client!.discard(targets); }) });
      items.push({ label: `Stash${n}`, onClick: () => doStashSelected(targets) });
      items.push({ separator: true });
      items.push({ label: `Ignore file${n}`, onClick: () => runAction(async () => { targets.forEach(p => client!.ignorePath(p, false)); }) });
      if (ext) items.push({ label: `Ignore *.${ext}`, onClick: () => runAction(async () => { client!.addToIgnore(`*.${ext}`); }) });
      items.push({ label: 'Ignore custom pattern…', onClick: doIgnorePattern });
      if (!staged) items.push({ separator: true }, { label: `Delete${n}`, danger: true, onClick: () => doDeleteMany(targets) });
    }
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, [selection, onSelectFilePath, client, status]);

  // Context menu for a Files-tree row.
  const onFileTreeContextMenu = useCallback((e: React.MouseEvent, path: string, isDir: boolean) => {
    e.preventDefault();
    const x = e.clientX, y = e.clientY;
    const ext = path.includes('.') ? path.split('.').pop() : '';
    const items: LoreMenuItem[] = [
      { label: 'Show in File Explorer', onClick: () => showInExplorer(absPath(path)) },
      { label: 'Open in Editor', onClick: () => openInEditor(absPath(path)) },
      { label: 'Copy Path', onClick: () => clipboard.writeText(path) },
      { label: 'Copy Full Path', onClick: () => clipboard.writeText(absPath(path)) },
      { separator: true },
    ];
    if (isDir) {
      items.push({ label: 'Check out folder (fetch to disk)', onClick: () => doCheckout(path, true) });
      items.push({ separator: true });
      items.push({ label: 'Ignore folder', onClick: () => doIgnore(path, true) });
    } else {
      const fetched = client!.isFetched(path);
      if (!fetched) {
        items.push({ label: 'Check out (fetch to disk)', onClick: () => doCheckout(path, false) });
        items.push({ separator: true });
      }
      items.push({ label: 'Dependencies…', onClick: () => setDepsPath(path) });
      items.push({ label: 'File Metadata…', onClick: () => openFileMetadata(path) });
      items.push({ label: 'Lock', onClick: () => runAction(async () => { await client!.lockAcquire([path]); }, NO_SCAN) });
      items.push({ label: 'Unlock', onClick: () => runAction(async () => { await client!.lockRelease([path]); }, NO_SCAN) });
      items.push({ label: 'Mergeability…', disabled: !fetched, onClick: () => openMergeabilityMenu(x, y, path) });
      items.push({ separator: true });
      items.push({ label: 'Ignore file', onClick: () => doIgnore(path, false) });
      if (ext) items.push({ label: `Ignore *.${ext}`, onClick: () => runAction(async () => { client!.addToIgnore(`*.${ext}`); }) });
      items.push({ label: 'Ignore custom pattern…', onClick: doIgnorePattern });
    }
    setMenu({ x, y, items });
  }, [client, status]);

  // Whether a file can be merged: its own setting wins over the repository's list of file types.
  const openMergeabilityMenu = async (x: number, y: number, path: string) => {
    try {
      const [now] = await client!.unmergeable([path]);
      const mark = (on: boolean, label: string) => `${on ? '● ' : '○ '}${label}`;
      const set = (decision: 'set' | 'clear' | 'auto') => runAction(() => client!.setUnmergeable([path], decision), NO_SCAN);
      const own = now?.source === 'file';
      setMenu({ x, y, items: [
        { label: mark(own && now.unmergeable, 'Unmergeable (lock before editing)'), onClick: () => set('set') },
        { label: mark(own && !now.unmergeable, 'Mergeable'), onClick: () => set('clear') },
        { label: mark(!own, `Decided by file type${!own && now?.unmergeable ? ' (unmergeable)' : ''}`), onClick: () => set('auto') },
        { separator: true },
        { label: 'Unmergeable File Types…', onClick: editUnmergeableTypes },
      ] });
    } catch (err) { showAlert(errorText(err), 'Lore error'); }
  };

  const editUnmergeableTypes = async () => {
    try {
      const now = (await client!.repositoryMetadataGet()).find(e => e.key === 'unmergeable')?.value ?? '';
      const answer = await showPrompt(
        'File extensions that can\'t be merged, separated by commas. ugit asks you to lock these files when you change them. This applies to everyone using the repository.',
        { title: 'Unmergeable File Types', defaultValue: now, placeholder: 'uasset, umap, png, fbx' });
      if (answer === null) return;
      const types = [...new Set(answer.split(/[\s,;]+/).map(s => s.replace(/^\*?\./, '').toLowerCase()).filter(Boolean))].join(',');
      if (types === now) return;
      runAction(async () => {
        if (types) await client!.repositoryMetadataSet([['unmergeable', types]]);
        else await client!.repositoryMetadataClear(['unmergeable']);
      }, NO_SCAN);
    } catch (err) { showAlert(errorText(err), 'Lore error'); }
  };

  const doGc = () => runAction(async () => { await client!.gc(); showAlert('Garbage collection complete.', 'Repository GC'); }, NO_SCAN);
  const doInstances = async () => {
    try {
      const list = await client!.instances();
      showAlert(list.map(i => `${i.path}\n    ${i.branch} @ ${i.revision.slice(0, 8)}${i.stale ? ' (folder missing)' : ''}`).join('\n\n') || 'No registered instances.', 'Instances');
    } catch (err) { showAlert(errorText(err), 'Lore error'); }
  };
  // Copy this working copy, local changes included, next to it or anywhere else.
  const doCloneInstance = async () => {
    const picked = await ipcRenderer.invoke('show-open-dialog', { properties: ['openDirectory', 'createDirectory'], title: 'Parent folder for the new working copy' });
    if (picked.canceled || !picked.filePaths.length) return;
    const name = await showPrompt('Folder name for the new working copy. It starts on the same revision, with your local changes.', { title: 'Clone Working Copy', defaultValue: `${repoName}-copy`, okLabel: 'Clone' });
    if (!name?.trim()) return;
    const target = `${picked.filePaths[0].replace(/[\\/]+$/, '')}/${name.trim()}`;
    setWorking(true);
    try {
      try {
        await client!.cloneInstance(target);
      } catch (err) {
        // Lore suggests copying when the drive can't share the files' data between folders.
        if (/only an instance on a shared store/.test(errorText(err)))
          throw new Error('Only a working copy that uses a shared store can be cloned this way, and this one has its own store. Clone the repository from its server instead, with "Use shared store" on.');
        if (!/allow a copy/.test(errorText(err))) throw err;
        const ok = await showConfirm('This drive can\'t share file data between folders, so every file has to be copied. That can take a while for a large repository, and other Lore commands wait until it\'s done.\n\nCopy the files?', 'Clone Working Copy');
        if (!ok) return;
        await client!.cloneInstance(target, true);
      }
      onOpenRepository?.(target);
    } catch (err) {
      showAlert(errorText(err), 'Lore error');
    } finally { setWorking(false); }
  };
  const doRenameRepository = async () => {
    try {
      const now = (await client!.repositoryMetadataGet()).find(e => e.key === 'name')?.value ?? '';
      const name = await showPrompt('New name on the server. Existing working copies keep working; new clones use the new name.', { title: 'Rename Repository', defaultValue: now, okLabel: 'Rename' });
      if (!name?.trim() || name.trim() === now) return;
      runAction(() => client!.renameRepository(name.trim()), NO_SCAN);
    } catch (err) { showAlert(errorText(err), 'Lore error'); }
  };
  const doLogout = () => runAction(async () => {
    if (await showConfirm('Remove the stored login for this server?', 'Log Out')) await client!.logout();
  }, NO_SCAN);
  const doResetToServer = () => runAction(async () => {
    const ok = await showConfirm('Reset to server: discard ALL uncommitted changes and sync to the latest remote revision?', 'Reset to server');
    if (!ok) return;
    await client!.sync({ reset: true });
  });
  const doClean = () => runAction(async () => {
    const untracked = (status?.unstaged ?? []).filter(f => f.code.toUpperCase().startsWith('A') && !f.path.endsWith('/')).map(f => f.path);
    if (!untracked.length) { showAlert('No untracked files to clean.', 'Clean working directory'); return; }
    const ok = await showConfirm(`Delete ${untracked.length} untracked file(s) from the working tree?`, 'Clean working directory');
    if (!ok) return;
    untracked.forEach(p => client!.deleteWorkingFile(p));
  });

  // Repository "…" menu.
  const onRepoMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const url = client?.serverUrl();
    setMenu({ x: r.left, y: r.bottom + 2, items: [
      { label: 'Open in File Explorer', onClick: () => showInExplorer(repoPath) },
      { label: 'Open in Editor', onClick: () => openInEditor(repoPath) },
      { label: 'Open in Console', onClick: () => openInConsole(repoPath) },
      { label: 'Copy Local Path', onClick: () => clipboard.writeText(repoPath) },
      { label: 'Copy Server URL', disabled: !url, onClick: () => url && clipboard.writeText(url) },
      { separator: true },
      { label: 'Recent Activity…', onClick: () => setShowActivity(true) },
      { label: 'Repository Metadata…', onClick: openRepositoryMetadata },
      { label: 'Unmergeable File Types…', onClick: editUnmergeableTypes },
      { label: 'Find Revision…', onClick: doFindRevision },
      { label: 'Repository Info…', onClick: doRepositoryInfo },
      { label: 'Verify Repository', onClick: doVerify },
      { label: 'Rename Repository…', onClick: doRenameRepository },
      { separator: true },
      { label: 'Run Garbage Collection', onClick: doGc },
      { label: 'List Instances…', onClick: doInstances },
      { label: 'Clone Working Copy…', onClick: doCloneInstance },
      { label: 'Clean Working Directory…', onClick: doClean },
      { separator: true },
      { label: 'Log In to Server…', disabled: !url, onClick: () => setShowLogin(true) },
      { label: 'Log Out', disabled: !url, onClick: doLogout },
      { separator: true },
      { label: 'Reset to Server…', danger: true, onClick: doResetToServer },
    ] });
  };

  // --- stashes (client-side emulation) ---
  const changesToStash = (filter?: Set<string>): StashInput[] => {
    if (!status) return [];
    const pick = (list: typeof status.unstaged, staged: boolean) => list
      .filter(f => !f.path.endsWith('/') && (!filter || filter.has(f.path)))
      .map(f => ({ path: f.path, change: f.code, staged, from: f.from }));
    return [...pick(status.unstaged, false), ...pick(status.staged, true)];
  };
  const doStashAll = () => {
    const files = changesToStash();
    if (!files.length) { showAlert('No changes to stash.', 'Stash'); return; }
    setStashDialog({ files, selectedOnly: false });
  };
  const doStashSelected = (targets: string[]) => {
    const files = changesToStash(new Set(targets));
    if (!files.length) { showAlert('No stashable changes in the selection.', 'Stash'); return; }
    setStashDialog({ files, selectedOnly: true });
  };
  const createStash = async (message: string, description: string, keep: boolean) => {
    if (!stashStore || !stashDialog) return;
    try {
      await stashStore.create({ message, description, branch: status?.branch ?? '', files: stashDialog.files, keep });
      await refresh();
    } catch (err) {
      showAlert(errorText(err), 'Stash error');
    }
  };
  const applyStash = (id: string, pop: boolean) => runAction(async () => { await stashStore!.apply(id, pop); });
  const openApplyStash = (s: LoreStash) => setApplyStashTarget(s);
  const deleteStash = (s: LoreStash) => {
    showConfirm(`Delete stash "${s.message}"? This cannot be undone.`, 'Delete stash').then(ok => {
      if (!ok) return;
      runAction(async () => {
        stashStore!.remove(s.id);
        if (selectedStash?.id === s.id) { setSelectedStash(null); setStashFile(null); }
      });
    });
  };
  const renameStash = async (s: LoreStash) => {
    const m = await showPrompt('Description:', { title: 'Rename Stash', defaultValue: s.message });
    if (m === null) return;
    const d = await showPrompt('Details (optional):', { title: 'Rename Stash', defaultValue: s.description, multiline: true });
    if (d === null) return;
    runAction(async () => { stashStore!.rename(s.id, m.trim() || s.message, d); }, NO_SCAN);
  };
  // Single click shows the stash's contents (does not apply it).
  const onSelectStash = (s: LoreStash) => {
    setSelectedStash(s);
    setStashFile(null);
    setSelectedPath(null);
    setRevDetail(null);
    setTreeFile(null);
  };
  const onSelectStashFile = (s: LoreStash, file: LoreStashFile) => {
    const media = mediaMime(file.path);
    const bytes = file.blob ? stashStore!.readBlobBytes(s.id, file.blob) : null;
    if (!bytes) { setStashFile({ file, kind: 'binary' }); return; }
    if (media) { setStashFile({ file, kind: media.kind, url: `data:${media.mime};base64,${bytes.toString('base64')}` }); return; }
    if (bytes.includes(0)) { setStashFile({ file, kind: 'binary' }); return; }
    setStashFile({ file, kind: 'text', content: bytes.toString('utf8') });
  };
  const onStashMenu = (e: React.MouseEvent, s: LoreStash) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items: [
      { label: 'Show Contents', onClick: () => onSelectStash(s) },
      { label: 'Apply…', onClick: () => openApplyStash(s) },
      { label: 'Rename…', onClick: () => renameStash(s) },
      { separator: true },
      { label: 'Delete…', danger: true, onClick: () => deleteStash(s) },
    ] });
  };

  // Branch row context menu.
  // Diff another branch against the current one: show the changes `source` has that current lacks.
  const doBranchDiff = (source: string) => runAction(async () => {
    const target = status?.branch;
    if (!target) return;
    const result = await client!.branchDiff(target, source);
    setViewMode('changes');
    setSelectedPath(null); setRevDetail(null); setSelectedStash(null); setTreeFile(null);
    setBranchDiff(result);
  }, NO_SCAN);

  // The branch's own changes: from where it split off, not from the other branch's latest.
  const onSelectBranchDiffFile = (file: LoreFileChange) => {
    setSelectedPath(file.path);
    clearMedia();
    setDiffText('');
    setDiffRequest({
      paths: file.from ? [file.from, file.path] : [file.path],
      source: branchDiff?.baseRevision ?? branchDiff?.targetRevision,
      target: branchDiff?.sourceRevision,
    });
  };

  // Open a key/value metadata editor for a branch (intrinsic keys shown read-only).
  const openBranchMetadata = async (branch: string) => {
    try {
      const all = await client!.branchMetadataGet(branch);
      const editable = all.filter(e => !BRANCH_SYSTEM_KEYS.has(e.key));
      setMetaEditor({
        title: `Branch metadata — ${branch}`,
        subtitle: 'Key/value attributes stored on the branch. Intrinsic fields are shown read-only.',
        entries: editable,
        readOnlyEntries: all.filter(e => BRANCH_SYSTEM_KEYS.has(e.key)),
        readOnly: false,
        onSave: async (pairs) => {
          try {
            const newKeys = new Set(pairs.map(([k]) => k));
            const removed = editable.map(e => e.key).filter(k => !newKeys.has(k));
            await client!.branchMetadataSet(branch, pairs);
            if (removed.length) await client!.branchMetadataClear(branch, removed);
            await refresh(NO_SCAN);
          } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
        },
      });
    } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
  };

  // Edit metadata on the staged revision (only the staged, not-yet-committed revision is editable).
  const openStagedRevisionMetadata = async () => {
    try {
      const all = await client!.revisionMetadataGet();
      const editable = all.filter(e => !REVISION_SYSTEM_KEYS.has(e.key));
      setMetaEditor({
        title: 'Revision metadata (staged)',
        subtitle: 'Attributes attached to the revision you are about to commit.',
        entries: editable,
        readOnlyEntries: all.filter(e => REVISION_SYSTEM_KEYS.has(e.key)),
        readOnly: false,
        onSave: async (pairs) => {
          try {
            const keys = new Set(pairs.map(([k]) => k));
            if (editable.some(e => !keys.has(e.key))) {
              // Revisions only support clearing everything, which would also take the record of
              // what a pending revert or cherry-pick is doing.
              if (status?.merge) throw new Error(`Metadata can't be removed while a ${status.merge.operation} is pending.`);
              await client!.revisionMetadataClear();
            }
            await client!.revisionMetadataSet(pairs);
            await refresh(NO_SCAN);
          } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
        },
      });
    } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
  };

  // View (read-only) the metadata stored on a committed revision.
  const viewRevisionMetadata = async (signature: string, number: number) => {
    try {
      const all = await client!.revisionMetadataGet(signature);
      setMetaEditor({
        title: `Revision ${number} metadata`,
        entries: all.filter(e => !REVISION_SYSTEM_KEYS.has(e.key)),
        readOnlyEntries: all.filter(e => REVISION_SYSTEM_KEYS.has(e.key)),
        readOnly: true,
      });
    } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
  };

  // Edit repository-level metadata (intrinsic keys shown read-only).
  const openRepositoryMetadata = async () => {
    try {
      const all = await client!.repositoryMetadataGet();
      const editable = all.filter(e => !REPO_SYSTEM_KEYS.has(e.key));
      setMetaEditor({
        title: 'Repository metadata',
        subtitle: 'Key/value attributes stored on the repository.',
        entries: editable,
        readOnlyEntries: all.filter(e => REPO_SYSTEM_KEYS.has(e.key)),
        readOnly: false,
        onSave: async (pairs) => {
          try {
            const newKeys = new Set(pairs.map(([k]) => k));
            const removed = editable.map(e => e.key).filter(k => !newKeys.has(k));
            await client!.repositoryMetadataSet(pairs);
            if (removed.length) await client!.repositoryMetadataClear(removed);
            await refresh(NO_SCAN);
          } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
        },
      });
    } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
  };

  // File metadata: editable only when the file is staged (set/clear act on the staged file);
  // otherwise show it read-only at the current revision.
  const openFileMetadata = async (filePath: string) => {
    try {
      const staged = !!status?.staged.some(f => f.path === filePath);
      const all = await client!.fileMetadataGet(filePath);
      setMetaEditor({
        title: `File metadata — ${filePath}`,
        subtitle: staged
          ? 'Attributes on this staged file.'
          : 'Read-only — Lore only lets you set file metadata while the file is staged.',
        entries: all,
        readOnlyEntries: [],
        readOnly: !staged,
        onSave: staged ? async (pairs) => {
          try {
            await client!.fileMetadataClear(filePath); // files support only clear-all, so reset then re-set
            await client!.fileMetadataSet(filePath, pairs);
            await refresh(NO_SCAN);
          } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
        } : undefined,
      });
    } catch (err) { showAlert(errorText(err), 'Lore metadata error'); }
  };

  const doVerify = () => runAction(async () => {
    const out = await client!.verify();
    showAlert(out.trim() || 'Repository state verified.', 'Verify repository');
  }, NO_SCAN);
  const doRepositoryInfo = async () => {
    try { showAlert((await client!.repositoryInfo()).trim() || 'No info.', 'Repository info'); }
    catch (err) { showAlert(errorText(err), 'Lore error'); }
  };

  // Find a revision by number or metadata (key or key=value) and open its detail.
  const doFindRevision = async () => {
    const q = await showPrompt('Revision number, metadata key, or key=value:', { title: 'Find Revision', okLabel: 'Find' });
    if (q == null || !q.trim()) return;
    const query = q.trim();
    try {
      let sigs: string[];
      if (/^\d+$/.test(query)) sigs = await client!.revisionFindByNumber(parseInt(query, 10));
      else { const [k, ...rest] = query.split('='); sigs = await client!.revisionFindByMetadata(k.trim(), rest.join('=').trim() || undefined); }
      if (!sigs.length) { showAlert(`No revision matched "${query}".`, 'Find revision'); return; }
      setViewMode('changes');
      await onSelectRevision({ signature: sigs[0] });
      if (sigs.length > 1) showAlert(`${sigs.length} revisions matched; showing the first.`, 'Find revision');
    } catch (err) { showAlert(errorText(err), 'Lore error'); }
  };

  const onBranchMenu = (e: React.MouseEvent, branch: string) => {
    e.preventDefault();
    const isCurrent = branch === status?.branch;
    const items: LoreMenuItem[] = [];
    if (!isCurrent) items.push(
      { label: 'Switch to Branch', onClick: () => doSwitchBranch(branch) },
      { label: `Merge into ${status?.branch}`, onClick: () => doMerge(branch) },
      { label: `Diff against ${status?.branch}`, onClick: () => doBranchDiff(branch) },
    );
    items.push({ label: 'Push', onClick: () => runAction(async () => { await client!.push(branch); }, NO_SCAN) });
    items.push({ separator: true });
    items.push({ label: 'Edit Metadata…', onClick: () => openBranchMetadata(branch) });
    items.push({ label: 'Protect', onClick: () => runAction(async () => { await client!.branchProtect(branch); }, NO_SCAN) });
    items.push({ label: 'Unprotect', onClick: () => runAction(async () => { await client!.branchUnprotect(branch); }, NO_SCAN) });
    if (!isCurrent) items.push({ label: 'Archive', danger: true, onClick: () => runAction(async () => { await client!.branchArchive(branch); }) });
    items.push({ separator: true });
    items.push({ label: 'Copy Branch Name', onClick: () => clipboard.writeText(branch) });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  // Revision (history / graph) context menu.
  const onRevisionMenu = (e: React.MouseEvent, rev: { signature: string; number: number; message: string }, isLatest: boolean) => {
    // Syncing to a bare signature also moves to the branch it was made on. For a revision in this
    // branch's own history, name the branch to stay on it.
    const inHistory = history.some(h => h.signature === rev.signature);
    const target = inHistory && status ? `${status.branch}@${rev.signature}` : rev.signature;
    e.preventDefault();
    const items: LoreMenuItem[] = [
      { label: 'Sync to This Revision', onClick: () => runAction(async () => { await client!.sync({ revision: target }); }) },
      { label: 'Reset Branch to Here…', danger: true, onClick: () => runAction(async () => { const ok = await showConfirm(`Reset ${status?.branch} to revision ${rev.number}? Later revisions that haven't been pushed are dropped from the branch.`, 'Reset branch'); if (ok) await client!.branchReset(rev.signature); }) },
      { label: 'New Branch from Here…', disabled: !inHistory, onClick: async () => { const name = await showPrompt(`Name for the branch starting at revision ${rev.number}:`, { title: 'New Branch', okLabel: 'Create' }); if (name?.trim()) runAction(async () => { await client!.createBranchAt(name.trim(), rev.signature); }); } },
      { separator: true },
      { label: 'Cherry-pick', onClick: () => doCherryPick(rev.signature) },
      { label: 'Revert', onClick: () => doRevert(rev.signature) },
    ];
    if (isLatest) items.push({ label: 'Amend Message…', onClick: async () => { const m = await showPrompt('Commit message:', { title: 'Amend Message', defaultValue: rev.message, multiline: true, okLabel: 'Amend' }); if (m?.trim()) runAction(async () => { await client!.amend(m.trim()); }, NO_SCAN); } });
    items.push({ label: 'View Metadata…', onClick: () => viewRevisionMetadata(rev.signature, rev.number) });
    items.push({ separator: true });
    items.push({ label: 'Copy Signature', onClick: () => clipboard.writeText(rev.signature) });
    items.push({ label: 'Copy Info', onClick: () => clipboard.writeText(`revision ${rev.number}\n${rev.signature}\n${rev.message}`) });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  const onSelectRevision = useCallback(async (rev: { signature: string }) => {
    setSelectedPath(null);
    setSelectedStash(null);
    setRevDetail(null);
    setBranchDiff(null);
    clearMedia();
    try {
      setRevDetail(await client!.revisionInfo(rev.signature));
    } catch (err) {
      showAlert(errorText(err), 'Lore revision error');
    }
  }, [client, showAlert]);

  // Lazily fetch a directory's children and merge them into the tree.
  const loadDir = useCallback(async (dirPath: string) => {
    if (!client || loadedDirs.has(dirPath)) return;
    try {
      const children = await client.tree(dirPath, 2);
      setTreeNodes(prev => {
        const seen = new Set(prev.map(n => n.path));
        return [...prev, ...children.filter(n => !seen.has(n.path))];
      });
      setLoadedDirs(prev => new Set(prev).add(dirPath));
    } catch (err) {
      showAlert(errorText(err), 'Lore tree error');
    }
  }, [client, loadedDirs, showAlert]);

  // Files view: show a FULL FILE VIEW (image preview / binary card / text content) plus the
  // asset's history. Each lookup is best-effort so an untracked (never-committed) file — which
  // has no `file history` — still opens cleanly instead of erroring.
  const onSelectTreeFile = useCallback(async (node: LoreTreeNode) => {
    setTreeFile(node);
    setSelectedPath(node.path);
    setRevDetail(null);
    setSelectedStash(null);
    setDiffRequest(null);
    setFileInfo(null);
    setFileHist([]);
    setFileBinary(false);
    setFileContent(null);
    setHistoryDiff(false);
    clearMedia();
    setFileLoading(true);
    try {
      // Un-fetched files (sparse/bare clone) aren't on disk — stream their content from the store
      // at the current head revision instead of reading the (absent) working file.
      const fetched = client!.isFetched(node.path);
      const headRev = status?.local.signature;
      const media = mediaMime(node.path);
      if (media) {
        setMediaKind(media.kind);
        setMediaRevs({ new: fetched ? null : headRev ?? null, old: null });
        const b64 = fetched
          ? client!.readWorkingFileBase64(node.path)
          : (headRev ? await client!.readFileAtRevisionBase64(node.path, headRev) : null);
        setMediaNewUrl(b64 ? `data:${media.mime};base64,${b64}` : null);
      } else if (client!.isProbablyBinary(node.path)) {
        setFileBinary(true);
      } else if (fetched) {
        try { setFileContent(client!.readWorkingFile(node.path)); } catch { setFileContent(''); }
      } else {
        const text = headRev ? await client!.readFileAtRevisionText(node.path, headRev) : null;
        setFileContent(text ?? '');
      }
      // Best-effort metadata; ignore failures (e.g. no history for an untracked file).
      const [info, hist] = await Promise.all([
        client!.fileInfo(node.path).catch(() => null),
        client!.fileHistory(node.path).catch(() => []),
      ]);
      setFileInfo(info);
      setFileHist(hist);
    } finally {
      setFileLoading(false);
    }
  }, [client, status]);

  // Diff a file at a specific point in its history (revision vs the previous one).
  const onSelectFileHistory = useCallback(async (idx: number) => {
    if (!treeFile) return;
    const cur = fileHist[idx];
    const prev = fileHist[idx + 1];
    setSelectedPath(treeFile.path);
    setHistoryDiff(true);
    const media = mediaMime(treeFile.path);
    if (media) {
      // old (previous revision) vs new (this revision) — image/audio diff.
      setMediaKind(media.kind);
      setMediaRevs({ new: cur.signature, old: prev?.signature ?? null });
      setMediaNewUrl(null);
      setMediaOldUrl(null);
      setMediaLoadingOld(true);
      try {
        const [newB64, oldB64] = await Promise.all([
          client!.readFileAtRevisionBase64(cur.path, cur.signature),
          prev ? client!.readFileAtRevisionBase64(prev.path, prev.signature) : Promise.resolve(null),
        ]);
        setMediaNewUrl(newB64 ? `data:${media.mime};base64,${newB64}` : null);
        setMediaOldUrl(oldB64 ? `data:${media.mime};base64,${oldB64}` : null);
      } finally { setMediaLoadingOld(false); }
      return;
    }
    // The file may have had another name on either side.
    setDiffText('');
    setDiffRequest({ paths: [prev?.path ?? cur.path, cur.path], source: prev?.signature ?? ZERO_SIGNATURE, target: cur.signature });
  }, [client, treeFile, fileHist]);

  // Diff a file as it changed in the detailed revision (revision vs its parent).
  const onSelectRevFile = (file: LoreFileChange) => {
    if (!revDetail) return;
    setSelectedPath(file.path);
    clearMedia();
    setDiffText('');
    setDiffRequest({
      paths: file.from ? [file.from, file.path] : [file.path],
      source: revDetail.revision.parent ?? ZERO_SIGNATURE,
      target: revDetail.revision.signature,
    });
  };

  const doSync = () => runAction(async () => {
    const r = await client!.sync();
    showAlert(
      r.upToDate ? `Already up to date (revision ${r.toRevision?.number ?? '?'}).`
        : r.hasConflicts ? 'The server\'s revisions conflict with yours. Resolve the conflicts in the Changes view, then commit to finish the merge.'
        : r.merged ? `Merged the server's revisions with yours as revision ${r.toRevision?.number}. Push to share it.`
        : `Synced ${r.branch} to revision ${r.toRevision?.number}.`,
      'Lore sync',
    );
    if (r.hasConflicts) setViewMode('changes');
  });

  const doPush = () => runAction(async () => {
    const r = await client!.push();
    showAlert(
      r.revisions
        ? `Pushed ${plural(r.revisions, 'revision')} to ${r.branch}${r.head ? `, now at revision ${r.head.number}` : ''} (${formatBytes(r.bytes)} sent).`
        : 'Nothing to push.',
      'Lore push',
    );
  }, NO_SCAN);

  const doLockAll = (paths: string[]) => runAction(() => client!.lockAcquire(paths), NO_SCAN);
  const doUnlock = (path: string) => runAction(async () => { await client!.lockRelease([path]); }, NO_SCAN);

  // Bisect: a stateless step search. Start with a good (start) and bad (end) revision; each step
  // syncs the working tree to the midpoint and we re-invoke with the chosen narrower range.
  const startBisect = () => runAction(async () => {
    if (!bisectStart || !bisectEnd) throw new Error('Pick a good (start) and a bad (end) revision first.');
    setBisect(await client!.bisect(bisectStart, bisectEnd));
  });
  const answerBisect = (contains: boolean) => runAction(async () => {
    const next = contains ? bisect?.ifContains : bisect?.ifClean;
    if (!next) return;
    setBisect(await client!.bisect(next.start, next.end));
  });
  const resetBisect = () => { setBisect(null); setBisectStart(''); setBisectEnd(''); };

  const doLinkAdd = () => runAction(async () => {
    if (!linkForm.path.trim() || !linkForm.url.trim()) throw new Error('Link mount path and repository URL are required');
    await client!.linkAdd(linkForm.path.trim(), linkForm.url.trim(), linkForm.src.trim() || '/');
    setLinkForm({ path: '', url: '', src: '/' }); setShowAddLink(false);
  });
  const doLinkRemove = (linkPath: string) => runAction(async () => { await client!.linkRemove(linkPath); });
  const doLinkUpdate = async (linkPath: string) => {
    const pin = await showPrompt(`Branch or revision to pin "${linkPath}" to. Leave it empty for the latest on its current branch.`, { title: 'Re-pin Link', okLabel: 'Re-pin' });
    if (pin == null) return;
    runAction(async () => { await client!.linkUpdate(linkPath, pin.trim() || undefined); });
  };
  const doLayerAdd = () => runAction(async () => {
    if (!layerForm.path.trim() || !layerForm.repo.trim()) throw new Error('Layer mount path and repository are required');
    await client!.layerAdd(layerForm.path.trim(), layerForm.repo.trim(), layerForm.src.trim() || '/', layerForm.meta.trim() || undefined);
    setLayerForm({ path: '', repo: '', src: '/', meta: '' }); setShowAddLayer(false);
  });
  const doLayerRemove = (path: string, repo?: string) => runAction(async () => { await client!.layerRemove(path, repo); });

  const doSwitchBranch = (name: string) => { if (name !== status?.branch) runAction(async () => { await client!.switchBranch(name); }); };
  const reportOperation = (r: LoreMergeResult, done: string, what: string) => {
    if (r.hasConflicts) {
      setViewMode('changes');
      showAlert(`${what} stopped with ${plural(r.conflicted.length, 'conflict')}:\n${r.conflicted.join('\n')}\n\nResolve them, then commit to finish.`, `Lore ${what.toLowerCase()}`);
    } else {
      showAlert(r.committed ? `${done} as revision ${r.revision?.number}.` : 'There was nothing to change.', `Lore ${what.toLowerCase()}`);
    }
  };
  const doMerge = (branch: string) => runAction(async () => {
    reportOperation(await client!.mergeStart(status!.branch, branch), `Merged ${branch}`, 'Merge');
  });
  const op = status?.merge?.operation ?? 'merge';
  const doResolve = (path: string, side: 'mine' | 'theirs') => runAction(async () => { await client!.conflictResolve(op, [path], side); });
  const doMergeAbort = () => runAction(async () => { await client!.conflictAbort(op); });
  const doRevert = (sig: string) => runAction(async () => { reportOperation(await client!.revert(sig), 'Reverted', 'Revert'); });
  const doCherryPick = (sig: string) => runAction(async () => { reportOperation(await client!.cherryPick(sig), 'Cherry-picked', 'Cherry-pick'); });
  const doCreateBranch = () => runAction(async () => {
    const name = newBranchName.trim();
    if (!name) throw new Error('Branch name is required');
    await client!.createBranch(name); // also switches to it
    setNewBranchName('');
    setShowNewBranch(false);
  });

  const startEditView = () => { setViewDraft(view ?? '/*\n!/folder/\n'); setEditingView(true); };
  const doSaveView = () => runAction(async () => {
    await client!.applyView(viewDraft);
    setEditingView(false);
  });

  // Check out (materialize) an un-fetched path from the Files view. Files already on disk are
  // left alone, local edits included.
  const doCheckout = (p: string, isDir: boolean) => runAction(async () => {
    if (!(await client!.checkOut(p, isDir))) showAlert(isDir ? 'Everything in this folder is already on disk.' : 'This file is already on disk.', 'Check out');
  });

  const stageAll = () => runAction(async () => { await client!.stage((status?.unstaged ?? []).map(f => f.path)); });
  const doCommit = () => runAction(async () => {
    const msg = commitMessage.trim()
      || (status?.merge ? `${{ merge: 'Merge', revert: 'Revert', 'cherry-pick': 'Cherry-pick' }[status.merge.operation]} ${status.merge.incoming?.slice(0, 8) ?? ''}`.trim() : '');
    if (!msg) throw new Error('Commit message is required');
    const result = await client!.commit(msg);
    setCommitMessage('');
    setLastCommit(result && commitSummary(result));
  });

  if (error && !status) {
    return (
      <div className="repository-view">
        <div className="loading" style={{ color: 'var(--danger-color)' }}>
          <h3>Lore error</h3>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{error}</pre>
          <button className="lore-mini-btn" onClick={() => refresh()}>Retry</button>
          {outdatedVersion && <p>This is {outdatedVersion}. ugit needs Lore {LORE_MIN_VERSION} or newer; update it in Settings → Lore.</p>}
        </div>
      </div>
    );
  }

  const lastCommand = commandState.length > 0 ? commandState[commandState.length - 1].command : '';
  const serverUrl = client ? client.serverUrl() : null;
  const whitespaceToggle = (
    <label style={{ fontSize: 11, fontWeight: 'normal', cursor: 'pointer', whiteSpace: 'nowrap' }}>
      <input type="checkbox" checked={ignoreWhitespace} onChange={(e) => setIgnoreWhitespace(e.target.checked)} style={{ verticalAlign: 'middle' }} /> Ignore whitespace
    </label>
  );

  return (
    <div className="repository-view">
      {/* Toolbar (reuses git toolbar styling) */}
      <div className="toolbar">
        <button className="toolbar-button" onClick={() => refresh()} disabled={busy}>
          <span className={`toolbar-button-icon ${busy ? 'spinning' : ''}`}>↻</span>
          <span className="toolbar-button-label">Refresh</span>
        </button>
        <div className="toolbar-separator" />
        <button className="toolbar-button" onClick={doSync} disabled={busy}>
          <span className="toolbar-button-icon">⤓</span>
          <span className="toolbar-button-label">{behind > 0 ? `Sync (${behind})` : 'Sync'}</span>
        </button>
        <button className="toolbar-button" onClick={doPush} disabled={busy}>
          <span className="toolbar-button-icon">⬆</span>
          <span className="toolbar-button-label">{ahead > 0 ? `Push (${ahead})` : 'Push'}</span>
        </button>
        <div className="toolbar-separator" />
        <div className="lore-view-toggle" role="tablist" title="Switch view">
          <button className={`toolbar-button ${viewMode === 'changes' ? 'active' : ''}`} onClick={() => setViewMode('changes')}>
            <span className="toolbar-button-icon">✎</span>
            <span className="toolbar-button-label">Changes</span>
          </button>
          <button className={`toolbar-button ${viewMode === 'files' ? 'active' : ''}`} onClick={() => setViewMode('files')}>
            <span className="toolbar-button-icon">🗂</span>
            <span className="toolbar-button-label">Files</span>
          </button>
          <button className={`toolbar-button ${viewMode === 'graph' ? 'active' : ''}`} onClick={() => setViewMode('graph')}>
            <span className="toolbar-button-icon">🕸</span>
            <span className="toolbar-button-label">Graph</span>
          </button>
        </div>
        <div className="toolbar-separator" />
        {status && (
          <div className={`lore-sync-gauge ${status.syncState}`}
            title={`local revision ${status.latest.number}, remote revision ${status.remote.number} (${SYNC_LABELS[status.syncState]})${onOldRevision ? `\nThe working copy is on revision ${status.local.number}. Sync to return to the latest.` : ''}`}>
            <button className={`lore-live ${live ? 'on' : ''}`} onClick={() => setShowActivity(true)}
              aria-label="Recent activity" title={live ? 'Live: updates as others push and lock. Click for recent activity.' : 'Not receiving updates from the server. Click for recent activity.'} />
            <span className="lore-sync-num">{status.latest.number}</span>
            <span className="lore-sync-arrow">{ahead > 0 && behind > 0 ? '⇄' : ahead > 0 ? '↑' : behind > 0 ? '↓' : status.syncState === 'in-sync' ? '=' : '·'}</span>
            <span className="lore-sync-num">{status.remote.number || '–'}</span>
            <span className="lore-sync-state">{SYNC_LABELS[status.syncState]}</span>
          </div>
        )}
        {commandState.length > 0 &&
          <div className="toolbar-status"><span className="toolbar-busy-spinner" title={lastCommand}>↻</span></div>}
      </div>

      <div className="repo-content-horizontal" onMouseMove={onMouseMove} onMouseUp={onMouseUp} onMouseLeave={onMouseUp}>
        {isLoading && !status && <div className="loading">Loading Lore repository...</div>}

        {status && (
          <>
            {/* Sidebar: repo info + branches + locks */}
            <div className="repo-sidebar" style={{ width: `${leftWidth}%` }}>
              <div className="lore-info-card">
                <div className="lore-info-card-header">
                  <span className="lore-repo-name" title={repoPath}>{repoName}</span>
                  <button className="lore-info-menu" onClick={onRepoMenu} title="Repository actions">⋯</button>
                </div>
                <div className="lore-info-line"><span className="lore-info-key">Local:</span> <span className="lore-info-local">{repoPath}</span></div>
                {serverUrl && <div className="lore-info-line"><span className="lore-info-key">Server:</span> <span className="lore-info-origin">{serverUrl}</span></div>}
                <div className="lore-info-line">
                  <span className="lore-info-key">Branch:</span> <span className="lore-info-branch">{status.branch}</span>
                  <span className={`lore-badge ${status.syncState}`} style={{ marginLeft: 6 }}>rev {status.local.number}{onOldRevision ? ` of ${status.latest.number}` : ''} · {SYNC_LABELS[status.syncState]}</span>
                </div>
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header">
                  <span>Branches</span>
                  <button className="lore-mini-btn" disabled={busy} onClick={() => setShowNewBranch(true)}>+ New</button>
                </div>
                {showNewBranch && (
                  <div className="lore-row always-actions">
                    <input
                      autoFocus
                      className="lore-new-branch-input lore-row-name"
                      value={newBranchName}
                      onChange={(e) => setNewBranchName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') doCreateBranch(); if (e.key === 'Escape') setShowNewBranch(false); }}
                      placeholder="new branch name"
                    />
                    <span className="lore-row-actions">
                      <button className="lore-mini-btn" disabled={busy || !newBranchName.trim()} onClick={doCreateBranch}>Create</button>
                      <button className="lore-mini-btn" onClick={() => setShowNewBranch(false)}>Cancel</button>
                    </span>
                  </div>
                )}
                {(branches?.local ?? []).map(b => (
                  <div
                    key={b.name}
                    className={`lore-row ${b.name === status.branch ? 'current' : ''}`}
                    onClick={() => doSwitchBranch(b.name)}
                    onContextMenu={(e) => onBranchMenu(e, b.name)}
                    title={b.name === status.branch ? 'Current branch' : 'Switch to this branch'}
                  >
                    <span className="lore-row-name">{b.name}</span>
                    <button className="lore-row-menu" disabled={busy} title="Branch actions"
                      onClick={(e) => { e.stopPropagation(); onBranchMenu(e, b.name); }}>⋯</button>
                  </div>
                ))}
                {(branches?.remoteOnly ?? []).map(b => (
                  <div key={b.id} className="lore-row" style={{ opacity: 0.7 }} onClick={() => doSwitchBranch(b.name)} title="On the server only. Click to switch to it.">
                    <span className="lore-row-name">{b.name}</span>
                    <span className="lore-row-note">on server</span>
                  </div>
                ))}
                {!branches?.local.length && <div className="lore-empty">no branches</div>}
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header"><span>Locks {lockList.length ? `(${lockList.length})` : ''}</span></div>
                {lockList.length ? lockList.map(l => (
                  <div key={`${l.branch}:${l.path}`} className="lore-row always-actions">
                    <span title="Locked" style={{ color: 'var(--warning-color)' }}>🔒</span>
                    <span className="lore-row-name" title={`${l.path}\nlocked by ${l.owner}${l.branch ? ` on ${client!.nameOfBranch(l.branch)}` : ''}${l.lockedAt ? `\n${new Date(l.lockedAt).toLocaleString()}` : ''}`}>{l.path}</span>
                    <span className="lore-lock-owner">{l.mine ? 'you' : l.owner === '<unknown>' ? '' : l.owner}</span>
                    <span className="lore-row-actions">
                      <button className="lore-mini-btn" disabled={busy} onClick={() => doUnlock(l.path)}>Release</button>
                    </span>
                  </div>
                )) : <div className="lore-empty">{locks ? 'no locked files' : 'unknown (server unreachable)'}</div>}
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header">
                  <span>Stashes {stashes.length ? `(${stashes.length})` : ''}</span>
                  <button className="lore-mini-btn" disabled={busy} onClick={doStashAll}>Stash all</button>
                </div>
                {stashes.length ? stashes.map(s => (
                  <div key={s.id} className={`lore-row ${selectedStash?.id === s.id ? 'selected' : ''}`}
                    onClick={() => onSelectStash(s)} onDoubleClick={() => openApplyStash(s)}
                    onContextMenu={(e) => onStashMenu(e, s)} title={`${s.message}${s.description ? '\n\n' + s.description : ''}\n\n${s.files.length} file(s) on ${s.branch} · ${new Date(s.date).toLocaleString()}\n\nClick to view · double-click to apply`}>
                    <span>📦</span>
                    <span className="lore-row-name">{s.message}</span>
                    <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>{s.files.length}</span>
                    <button className="lore-row-menu" disabled={busy} title="Stash actions"
                      onClick={(e) => { e.stopPropagation(); onStashMenu(e, s); }}>⋯</button>
                  </div>
                )) : <div className="lore-empty">no stashes</div>}
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header">
                  <span>Sparse view</span>
                  {!editingView && <button className="lore-mini-btn" disabled={busy} onClick={startEditView}>Edit</button>}
                </div>
                {editingView ? (
                  <div style={{ padding: '4px 10px 8px' }}>
                    <textarea
                      className="lore-commit-input"
                      style={{ minHeight: 72, fontFamily: 'monospace' }}
                      value={viewDraft}
                      onChange={(e) => setViewDraft(e.target.value)}
                      placeholder={'/*\n!/src/'}
                    />
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', margin: '4px 0' }}>
                      gitignore-style: <code>/*</code> leaves everything out, <code>!/path/</code> brings a folder back.
                      Empty checks out everything. Applying it fetches and removes files on disk right away;
                      files with local edits are never removed.
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="lore-mini-btn" disabled={busy} onClick={doSaveView}>Apply</button>
                      <button className="lore-mini-btn" onClick={() => setEditingView(false)}>Cancel</button>
                    </div>
                  </div>
                ) : view ? (
                  <pre style={{ margin: 0, padding: '4px 10px 8px', fontSize: 12, whiteSpace: 'pre-wrap', color: 'var(--text-primary)' }}>{view.trim()}</pre>
                ) : (
                  <div className="lore-empty">Full checkout (no view filter)</div>
                )}
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header">
                  <span>Links {links.length ? `(${links.length})` : ''}</span>
                  {!showAddLink && <button className="lore-mini-btn" disabled={busy} onClick={() => setShowAddLink(true)}>+ Link</button>}
                </div>
                {showAddLink && (
                  <div style={{ padding: '4px 10px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <input className="lore-new-branch-input" placeholder="mount path (e.g. vendor)" value={linkForm.path} onChange={(e) => setLinkForm({ ...linkForm, path: e.target.value })} />
                    <input className="lore-new-branch-input" placeholder="lore://host:port/repo" value={linkForm.url} onChange={(e) => setLinkForm({ ...linkForm, url: e.target.value })} />
                    <input className="lore-new-branch-input" placeholder="source path (default /)" value={linkForm.src} onChange={(e) => setLinkForm({ ...linkForm, src: e.target.value })} />
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="lore-mini-btn" disabled={busy} onClick={doLinkAdd}>Add</button>
                      <button className="lore-mini-btn" onClick={() => setShowAddLink(false)}>Cancel</button>
                    </div>
                  </div>
                )}
                {links.map(l => (
                  <div key={l.linkPath} className="lore-row always-actions" title={`${l.linkPath} ← ${l.sourcePath}${l.branch ? ` on ${l.branch}` : ''}${l.revision ? ` @ ${l.revision.slice(0, 8)}` : ''}`}>
                    <span className="lore-row-name">{l.linkPath} ← {l.sourcePath}</span>
                    <span className="lore-row-actions">
                      <button className="lore-mini-btn" disabled={busy} onClick={() => doLinkUpdate(l.linkPath)}>Re-pin…</button>
                      <button className="lore-mini-btn" disabled={busy} onClick={() => doLinkRemove(l.linkPath)}>Remove</button>
                    </span>
                  </div>
                ))}
                {!links.length && !showAddLink && <div className="lore-empty">no links</div>}
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header">
                  <span>Layers {layers.length ? `(${layers.length})` : ''}</span>
                  {!showAddLayer && <button className="lore-mini-btn" disabled={busy} onClick={() => setShowAddLayer(true)}>+ Layer</button>}
                </div>
                {showAddLayer && (
                  <div style={{ padding: '4px 10px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <input className="lore-new-branch-input" placeholder="mount path (e.g. overlay)" value={layerForm.path} onChange={(e) => setLayerForm({ ...layerForm, path: e.target.value })} />
                    <input className="lore-new-branch-input" placeholder="repository name, id or URL" value={layerForm.repo} onChange={(e) => setLayerForm({ ...layerForm, repo: e.target.value })} />
                    <input className="lore-new-branch-input" placeholder="source path (default /)" value={layerForm.src} onChange={(e) => setLayerForm({ ...layerForm, src: e.target.value })} />
                    <input className="lore-new-branch-input" placeholder="metadata key for matching (optional)" value={layerForm.meta} onChange={(e) => setLayerForm({ ...layerForm, meta: e.target.value })} />
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="lore-mini-btn" disabled={busy} onClick={doLayerAdd}>Add</button>
                      <button className="lore-mini-btn" onClick={() => setShowAddLayer(false)}>Cancel</button>
                    </div>
                  </div>
                )}
                {layers.map((l, i) => (
                  <div key={`${l.repository}:${i}`} className="lore-row always-actions" title={`${l.targetPath} ← ${l.sourcePath} of ${l.repository} @ ${l.revision.slice(0, 8)}${l.metadata ? `, matched by ${l.metadata}` : ''}`}>
                    <span className="lore-row-name">{l.targetPath} ← {l.sourcePath}</span>
                    <span className="lore-row-actions">
                      <button className="lore-mini-btn" disabled={busy} onClick={() => doLayerRemove(l.targetPath, l.repository)}>Remove</button>
                    </span>
                  </div>
                ))}
                {!layers.length && !showAddLayer && <div className="lore-empty">no layers</div>}
              </div>

              <div className="lore-sidebar-section">
                <div className="lore-section-header">
                  <span>Bisect</span>
                  {bisect && <button className="lore-mini-btn" onClick={resetBisect}>Reset</button>}
                </div>
                {!bisect ? (
                  <div style={{ padding: '4px 10px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Good (last revision <em>without</em> the change):</span>
                    <select className="lore-new-branch-input" value={bisectStart} onChange={(e) => setBisectStart(e.target.value)}>
                      <option value="">select revision…</option>
                      {history.map(h => <option key={`s${h.signature}`} value={`@${h.number}`}>@{h.number} {h.message.split('\n')[0]}</option>)}
                    </select>
                    <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>Bad (first revision <em>with</em> the change):</span>
                    <select className="lore-new-branch-input" value={bisectEnd} onChange={(e) => setBisectEnd(e.target.value)}>
                      <option value="">select revision…</option>
                      {history.map(h => <option key={`e${h.signature}`} value={`@${h.number}`}>@{h.number} {h.message.split('\n')[0]}</option>)}
                    </select>
                    <button className="lore-mini-btn" disabled={busy || !bisectStart || !bisectEnd} onClick={startBisect}>Start bisect</button>
                  </div>
                ) : bisect.complete ? (
                  <div style={{ padding: '4px 10px 8px' }}>
                    <div style={{ fontSize: 12 }}>First revision with the change: <strong>{bisect.culprit ?? '?'}</strong></div>
                    <button className="lore-mini-btn" style={{ marginTop: 6 }} onClick={resetBisect}>Done</button>
                  </div>
                ) : (
                  <div style={{ padding: '4px 10px 8px' }}>
                    <div style={{ fontSize: 12, marginBottom: 6 }}>
                      Testing <strong>@{bisect.midpoint?.number ?? '?'}</strong> — the working tree is synced to it.
                      Does this revision contain the change you're hunting?
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button className="lore-mini-btn" disabled={busy} onClick={() => answerBisect(true)}>Contains it (bad)</button>
                      <button className="lore-mini-btn" disabled={busy} onClick={() => answerBisect(false)}>Clean (good)</button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="horizontal-splitter-handle" onMouseDown={onSplitterDown}>
              <div className="horizontal-splitter-line" />
            </div>

            {/* Content: changes + commit | diff + history */}
            <div className="repo-content-viewer" style={{ width: `${100 - leftWidth}%`, display: 'flex', flexDirection: 'column' }}>
              {outdatedVersion && (
                <div className="lore-notice">
                  <span>This is {outdatedVersion}, but ugit needs Lore {LORE_MIN_VERSION} or newer, so parts of this view may not work. Update it in Settings → Lore.</span>
                </div>
              )}
              {status.syncState === 'unauthorized' && (
                <div className="lore-notice">
                  <span>You aren't logged in to this repository's server, or your account has no access.</span>
                  <button className="lore-mini-btn" onClick={() => setShowLogin(true)}>Log in…</button>
                </div>
              )}
              {status.merge?.inProgress && (
                <div className="lore-merge-banner">
                  <span>
                    {OPERATION_LABELS[status.merge.operation]}
                    {status.merge.incoming ? <> — revision <code>{status.merge.incoming.slice(0, 8)}</code></> : null}
                  </span>
                  <span>{status.conflicted.length > 0
                    ? `${status.conflicted.length} conflict(s) to resolve`
                    : 'conflicts resolved — Commit to finish'}</span>
                  <span style={{ flex: 1 }} />
                  <button className="lore-mini-btn" disabled={busy} onClick={doMergeAbort}>Abort {status.merge.operation}</button>
                </div>
              )}
              {viewMode === 'graph' ? (
                <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                  <div className="lore-detail-header" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>Revision graph ({graph.length})</span>
                    <span style={{ flex: 1 }} />
                    <button className="lore-mini-btn" onClick={() => setViewMode('changes')}>Close</button>
                  </div>
                  <div style={{ height: 'calc(100% - 30px)' }}>
                    <LoreRevisionGraph
                      revisions={graph}
                      localHead={status.local.signature}
                      remoteHead={status.remote.signature}
                      selectedSignature={revDetail?.revision.signature}
                      onSelect={(rev) => { onSelectRevision(rev); }}
                      onContextMenu={(e, rev) => onRevisionMenu(e, rev, rev.signature === status.local.signature)}
                    />
                  </div>
                </div>
              ) : viewMode === 'files' ? (
                <div className="lore-content-cols" style={{ flex: 1, minHeight: 0 }}
                  onMouseMove={onContentMouseMove} onMouseUp={onContentMouseUp} onMouseLeave={onContentMouseUp}>
                  <div className="lore-changes-col" style={{ width: `${contentLeftWidth}%`, flexShrink: 0 }}>
                    <div className="lore-changes-group-header"><span>Repository tree</span></div>
                    <div className="lore-changes-scroll">
                      <LoreRepositoryTree
                        nodes={treeNodes}
                        lockOwners={lockOwners}
                        statusByPath={statusByPath}
                        unfetchedPaths={unfetchedPaths}
                        selectedPath={treeFile?.path ?? null}
                        onSelect={onSelectTreeFile}
                        loadedDirs={loadedDirs}
                        onExpand={loadDir}
                        onContextMenu={onFileTreeContextMenu}
                        busy={busy}
                      />
                    </div>
                  </div>
                  <div className="horizontal-splitter-handle" onMouseDown={onContentSplitterDown}>
                    <div className="horizontal-splitter-line" />
                  </div>
                  <div className="lore-detail-col">
                    <div className="lore-detail-header" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ flex: 1 }}>{treeFile ? treeFile.path : 'File'}</span>
                      {treeFile && !historyDiff && !mediaKind && !fileBinary && fileHist.length > 0 && client!.isFetched(treeFile.path) && (
                        <button className="lore-mini-btn" onClick={() => setShowBlame(b => !b)} title="Show who last changed each line">
                          {showBlame ? 'Hide blame' : 'Blame'}
                        </button>
                      )}
                      {historyDiff && !mediaKind && whitespaceToggle}
                    </div>
                    {treeFile && fileInfo && (
                      <div className="lore-file-meta">
                        size <code>{fileInfo.size}</code> · status <code>{fileInfo.status || '-'}</code>
                        {fileInfo.hash && <> · hash <code>{fileInfo.hash.slice(0, 12)}</code></>}
                        {lockOwners.has(treeFile.path) && <> · 🔒 <code>{lockOwners.get(treeFile.path)}</code></>}
                      </div>
                    )}
                    <div className="lore-diff-area">
                      {!treeFile ? <div className="lore-empty">Select a file to see its content and history.</div>
                        : fileLoading ? <div className="lore-empty">Loading…</div>
                        : historyDiff && mediaKind ? (
                          <>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 4 }}>
                              <button className="lore-mini-btn" onClick={() => setHistoryDiff(false)}>← file</button>
                            </div>
                            <LoreMediaView kind={mediaKind} name={treeFile.path} readFile={readMediaFile} newUrl={mediaNewUrl} oldUrl={mediaOldUrl} loadingOld={mediaLoadingOld} />
                          </>
                        ) : historyDiff ? (
                          <>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 4 }}>
                              <button className="lore-mini-btn" onClick={() => setHistoryDiff(false)}>← file</button>
                            </div>
                            {diffLoading ? <div className="lore-empty">Loading diff…</div> : <LoreDiffView diff={diffText} binary={diffBinary} />}
                          </>
                        ) : mediaKind ? (
                          <LoreMediaView kind={mediaKind} name={treeFile.path} readFile={readMediaFile} newUrl={mediaNewUrl} />
                        ) : fileBinary ? (
                          <div style={{ padding: 16 }}>
                            <div style={{ fontSize: 32, marginBottom: 8 }}>📦</div>
                            <div style={{ fontWeight: 600, marginBottom: 8 }}>Binary asset</div>
                            <div className="lore-file-meta" style={{ padding: 0, lineHeight: 1.8 }}>
                              <div>name: <code>{treeFile.name}</code></div>
                              <div>size: <code>{formatBytes(fileInfo?.size ?? treeFile.size)}</code></div>
                              {fileInfo?.type && <div>type: <code>{fileInfo.type}</code></div>}
                              {fileInfo?.hash && <div>hash: <code>{fileInfo.hash.slice(0, 16)}</code></div>}
                              <div>revisions: <code>{fileHist.length}</code>{fileHist[0] && <> · latest: <code>{fileHist[0].message}</code></>}</div>
                              {lockOwners.has(treeFile.path) && <div>🔒 locked by <code>{lockOwners.get(treeFile.path)}</code></div>}
                            </div>
                            <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 10 }}>
                              Content-defined chunking — no text diff. Use the history below to see when it changed.
                            </div>
                          </div>
                        ) : showBlame && fileHist.length > 0 && client!.isFetched(treeFile.path) ? (
                          <LoreBlameView client={client!} path={treeFile.path} content={fileContent ?? ''}
                            onSelectRevision={(signature) => { setViewMode('changes'); onSelectRevision({ signature }); }} />
                        ) : (
                          <pre className="lore-file-content">{fileContent ?? ''}</pre>
                        )}
                    </div>
                    <div className="lore-history-area">
                      <div className="lore-detail-header">File history{treeFile ? `: ${treeFile.name}` : ''}</div>
                      {fileHist.length ? fileHist.map((h, i) => (
                        <div key={`${h.signature}:${i}`} className="lore-history-row lore-row" onClick={() => onSelectFileHistory(i)} title={[h.author, h.date, 'Click to see what changed'].filter(Boolean).join(' · ')}>
                          <span className="lore-code" style={{ color: changeColor(h.change) }}>{h.change}</span>
                          <span className="lore-history-num">{h.number}</span>
                          <span className="lore-row-name">{h.message}</span>
                          <span className="lore-row-note">{h.author}</span>
                        </div>
                      )) : <div className="lore-empty">{treeFile ? 'no history' : 'select a file'}</div>}
                    </div>
                  </div>
                </div>
              ) : (
              <div className="lore-content-cols" style={{ flex: 1, minHeight: 0 }}
                onMouseMove={onContentMouseMove} onMouseUp={onContentMouseUp} onMouseLeave={onContentMouseUp}>
                <div className="lore-changes-col" style={{ width: `${contentLeftWidth}%`, flexShrink: 0 }}>
                  {lockedByOthers.length > 0 && (
                    <div className="lore-notice">
                      <span title={lockedByOthers.join('\n')}>
                        {lockedByOthers.length === 1 ? `${lockedByOthers[0]} can't be merged, and is locked by ${lockByPath.get(lockedByOthers[0])!.owner}.` : `${lockedByOthers.length} files you changed can't be merged, and are locked by other people.`} Check with them before you commit.
                      </span>
                    </div>
                  )}
                  {needLock.length > 0 && (
                    <div className="lore-notice">
                      <span title={needLock.join('\n')}>
                        {needLock.length === 1 ? `${needLock[0]} can't be merged and isn't locked.` : `${needLock.length} files you changed can't be merged and aren't locked.`} Lock {needLock.length === 1 ? 'it' : 'them'} so nobody else edits {needLock.length === 1 ? 'it' : 'them'} meanwhile.
                      </span>
                      <button className="lore-mini-btn" disabled={busy} onClick={() => doLockAll(needLock)}>Lock</button>
                    </div>
                  )}
                  <div className="lore-changes-scroll">
                    {status.conflicted.length > 0 && (
                      <>
                        <div className="lore-changes-group-header conflict"><span>Conflicts ({status.conflicted.length})</span></div>
                        {status.conflicted.map(f => (
                          <div
                            key={`conflict:${f.path}`}
                            className={`lore-row ${selectedPath === f.path ? 'selected' : ''}`}
                            onClick={() => onSelectFile(f)}
                          >
                            <span className="lore-code" style={{ color: 'var(--danger-color)' }}>!</span>
                            <span className="lore-row-name" title={f.path}>{f.path}</span>
                            <span className="lore-row-actions">
                              <button className="lore-mini-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); setResolvingPath(f.path); }} title="Open the 3-way resolver">Resolve…</button>
                              <button className="lore-mini-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); doResolve(f.path, 'mine'); }} title="Resolve using my changes">Mine</button>
                              <button className="lore-mini-btn" disabled={busy} onClick={(e) => { e.stopPropagation(); doResolve(f.path, 'theirs'); }} title="Resolve using their changes">Theirs</button>
                            </span>
                          </div>
                        ))}
                      </>
                    )}
                    <div className="lore-changes-group-header">
                      <span>Changes not staged</span>
                      <button className="lore-mini-btn" onClick={stageAll} disabled={busy || !status.unstaged.length}>Stage all</button>
                    </div>
                    <LoreChangeTree
                      changes={status.unstaged} busy={busy}
                      selection={selection} onRowClick={onRowClick}
                      onRowContextMenu={(e, path, isDir) => onChangeContextMenu(e, path, isDir, false)}
                      lockedPaths={lockedPaths} unmergeablePaths={unmergeablePaths}
                    />

                    <div className="lore-changes-group-header"><span>Staged for commit</span></div>
                    <LoreChangeTree
                      changes={status.staged} busy={busy}
                      selection={selection} onRowClick={onRowClick}
                      onRowContextMenu={(e, path, isDir) => onChangeContextMenu(e, path, isDir, true)}
                      lockedPaths={lockedPaths} unmergeablePaths={unmergeablePaths}
                    />
                  </div>
                  <div className="lore-commit-box">
                    <textarea
                      className="lore-commit-input"
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      placeholder="Commit message"
                    />
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <button
                        className="lore-primary-btn"
                        onClick={doCommit}
                        disabled={busy || !status.staged.length || (!commitMessage.trim() && !status.merge?.inProgress)}
                      >
                        {status.merge ? `Complete ${status.merge.operation}` : 'Commit'} {status.staged.length ? `(${status.staged.length})` : ''}
                      </button>
                      <button className="lore-mini-btn" disabled={busy || !status.staged.length}
                        title="Edit key/value metadata on the staged revision" onClick={openStagedRevisionMetadata}>
                        Metadata…
                      </button>
                      {lastCommit && <span className="lore-row-note" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={lastCommit}>{lastCommit}</span>}
                    </div>
                  </div>
                </div>

                <div className="horizontal-splitter-handle" onMouseDown={onContentSplitterDown}>
                  <div className="horizontal-splitter-line" />
                </div>

                <div className="lore-detail-col">
                  <div className="lore-detail-header">
                    {selectedStash ? `Stash: ${selectedStash.message}`
                      : selectedPath ? `Diff: ${selectedPath}`
                      : branchDiff ? `Branch diff: ${branchDiff.sourceBranch} → ${branchDiff.targetBranch}`
                      : revDetail ? `Revision ${revDetail.revision.number}`
                      : 'Diff'}
                    {selectedPath && (revDetail || branchDiff) && (
                      <button className="lore-mini-btn" style={{ marginLeft: 8 }} onClick={() => setSelectedPath(null)}>← back</button>
                    )}
                    {branchDiff && !selectedPath && (
                      <button className="lore-mini-btn" style={{ marginLeft: 8 }} onClick={() => setBranchDiff(null)}>Close</button>
                    )}
                    {selectedPath && !mediaKind && !selectedStash && <span style={{ marginLeft: 8 }}>{whitespaceToggle}</span>}
                  </div>
                  <div className="lore-diff-area">
                    {selectedStash ? (
                      stashFile ? (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 4 }}>
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{stashFile.file.path}</span>
                            <button className="lore-mini-btn" onClick={() => setStashFile(null)}>← files</button>
                          </div>
                          {stashFile.kind === 'binary'
                            ? <div className="lore-empty">Binary file — no preview.</div>
                            : stashFile.kind === 'text'
                              ? <pre className="lore-file-content">{stashFile.content ?? ''}</pre>
                              : <LoreMediaView kind={stashFile.kind} name={stashFile.file.path} newUrl={stashFile.url ?? null} />}
                        </>
                      ) : (
                        <div style={{ padding: 8 }}>
                          <div style={{ fontSize: 13, fontWeight: 600 }}>{selectedStash.message}</div>
                          {selectedStash.description && <div style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap', margin: '4px 0' }}>{selectedStash.description}</div>}
                          <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>on {selectedStash.branch} · {new Date(selectedStash.date).toLocaleString()}</div>
                          <div style={{ display: 'flex', gap: 6, margin: '8px 0' }}>
                            <button className="lore-mini-btn" disabled={busy} onClick={() => openApplyStash(selectedStash)}>Apply…</button>
                            <button className="lore-mini-btn" disabled={busy} onClick={() => deleteStash(selectedStash)}>Delete…</button>
                          </div>
                          <div className="lore-changes-group-header"><span>Files ({selectedStash.files.length})</span></div>
                          {selectedStash.files.map(f => (
                            <div key={f.path} className={`lore-row ${stashFile?.file.path === f.path ? 'selected' : ''}`} onClick={() => onSelectStashFile(selectedStash, f)} title={f.path}>
                              <span className="lore-code" style={{ color: changeColor(f.change) }}>{f.change}</span>
                              <span className="lore-row-name">{f.path}</span>
                              {f.staged && <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>staged</span>}
                            </div>
                          ))}
                        </div>
                      )
                    ) : selectedPath && mediaKind ? (
                      <LoreMediaView kind={mediaKind} name={selectedPath} readFile={readMediaFile} newUrl={mediaNewUrl} oldUrl={mediaOldUrl} loadingOld={mediaLoadingOld} />
                    ) : selectedPath ? (
                      diffLoading ? <div className="lore-empty">Loading diff…</div> : <LoreDiffView diff={diffText} binary={diffBinary} />
                    ) : branchDiff ? (
                      <div style={{ padding: 8 }}>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                          Changes on <strong>{branchDiff.sourceBranch}</strong> not in <strong>{branchDiff.targetBranch}</strong> (since their common ancestor).
                          {branchDiff.files.some(f => f.conflicted) && ' Files marked ! changed on both branches and may conflict.'}
                        </div>
                        <div className="lore-changes-group-header"><span>Changed files ({branchDiff.files.length})</span></div>
                        {branchDiff.files.length ? branchDiff.files.map(f => (
                          <div key={f.path} className="lore-row" onClick={() => onSelectBranchDiffFile(f)} title={f.from ? `${f.path}\nmoved from ${f.from}` : f.path}>
                            <span className="lore-code" style={{ color: f.conflicted ? 'var(--danger-color)' : changeColor(f.code) }}>{f.conflicted ? '!' : f.code}</span>
                            <span className="lore-row-name">{f.path}</span>
                          </div>
                        )) : <div className="lore-empty">no differences</div>}
                      </div>
                    ) : revDetail ? (
                      <div style={{ padding: 8 }}>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>
                          <div style={{ whiteSpace: 'pre-wrap', color: 'var(--text-primary)' }}>{revDetail.revision.message}</div>
                          <div style={{ fontFamily: 'monospace' }}>sig {revDetail.revision.signature.slice(0, 12)}</div>
                          {revDetail.revision.parents.length > 0 && <div style={{ fontFamily: 'monospace' }}>{revDetail.revision.parents.length > 1 ? 'parents' : 'parent'} {revDetail.revision.parents.map(s => s.slice(0, 12)).join(', ')}</div>}
                          <div>{[revDetail.revision.author, revDetail.revision.branch, revDetail.revision.date].filter(Boolean).join(' · ')}</div>
                        </div>
                        <div className="lore-changes-group-header"><span>Changed files ({revDetail.files.length})</span></div>
                        {revDetail.files.length ? revDetail.files.map(f => (
                          <div key={f.path} className="lore-row" onClick={() => onSelectRevFile(f)}>
                            <span className="lore-code" style={{ color: changeColor(f.code) }}>{f.code}</span>
                            <span className="lore-row-name" title={f.path}>{f.path}{f.from && <span className="lore-row-note"> ← {f.from}</span>}</span>
                          </div>
                        )) : <div className="lore-empty">no file changes</div>}
                      </div>
                    ) : (
                      <div className="lore-empty">Select a file to view its diff, or a revision below.</div>
                    )}
                  </div>
                  <div className="lore-history-area">
                    <div className="lore-detail-header">History</div>
                    {history.length ? history.map((h, idx) => (
                      <div
                        key={h.signature}
                        className={`lore-history-row lore-row ${revDetail?.revision.signature === h.signature ? 'selected' : ''}`}
                        onClick={() => onSelectRevision(h)}
                        onContextMenu={(e) => onRevisionMenu(e, h, idx === 0)}
                        title={[h.author, h.branch, h.date].filter(Boolean).join(' · ')}
                      >
                        <span className="lore-history-num">{h.number}</span>
                        <span className="lore-row-name">{h.message.split('\n')[0]}</span>
                        <span className="lore-row-note">{h.author}</span>
                        <button className="lore-row-menu" disabled={busy} title="Revision actions"
                          onClick={(e) => { e.stopPropagation(); onRevisionMenu(e, h, idx === 0); }}>⋯</button>
                      </div>
                    )) : <div className="lore-empty">no revisions</div>}
                  </div>
                </div>
              </div>
              )}
            </div>
          </>
        )}
      </div>

      {menu && <LoreContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}

      {stashDialog && (
        <LoreStashDialog
          fileCount={stashDialog.files.length}
          selectedOnly={stashDialog.selectedOnly}
          onClose={() => setStashDialog(null)}
          onCreate={createStash}
        />
      )}

      {applyStashTarget && (
        <LoreApplyStashDialog
          stash={applyStashTarget}
          onClose={() => setApplyStashTarget(null)}
          onApply={async (pop) => { await applyStash(applyStashTarget.id, pop); if (pop) { setSelectedStash(null); setStashFile(null); } }}
        />
      )}

      {metaEditor && (
        <MetadataDialog
          title={metaEditor.title}
          subtitle={metaEditor.subtitle}
          entries={metaEditor.entries}
          readOnlyEntries={metaEditor.readOnlyEntries}
          readOnly={metaEditor.readOnly}
          onClose={() => setMetaEditor(null)}
          onSave={metaEditor.onSave}
        />
      )}

      {depsPath && client && (
        <DependenciesDialog
          client={client}
          path={depsPath}
          onClose={() => setDepsPath(null)}
          onError={(message) => showAlert(message, 'Lore dependency error')}
        />
      )}

      {showActivity && client && (
        <LoreActivityDialog client={client} activity={activity} live={live} onClose={() => setShowActivity(false)} />
      )}

      {showLogin && serverUrl && (
        <LoreLoginDialog
          serverUrl={serverUrl}
          onClose={() => setShowLogin(false)}
          onLoggedIn={() => { setShowLogin(false); client?.resetUser(); refresh(NO_SCAN); }}
        />
      )}

      {resolvingPath && client && (
        <LoreMergeResolver
          client={client}
          path={resolvingPath}
          operation={status?.merge?.operation ?? 'merge'}
          onClose={() => setResolvingPath(null)}
          onResolved={() => { setResolvingPath(null); refresh(); }}
        />
      )}
    </div>
  );
}

export default LoreRepositoryView;
