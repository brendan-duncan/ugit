import fs from 'fs';
import os from 'os';
import path from 'path';
import { runLore, runLoreJson, runLoreStreaming, parseLoreEvent, LoreCommandError, LoreErrorCode, LoreEvent, LoreProcessResult } from './loreProcess';
import {
  toStatus,
  toHistory,
  toCommitResult,
  toRevisionDetail,
  toFileHistory,
  toBlame,
  toFoundRevisions,
  toBisectStep,
  toDiff,
  diffToText,
  toBranches,
  toBranchCreate,
  toBranchSwitch,
  toBranchDiff,
  toMergeResult,
  toPushResult,
  toSyncResult,
  toLocks,
  toLinks,
  toLayers,
  toUnmergeable,
  toUsers,
  toTree,
  toFileInfo,
  toMetadata,
  toDependencies,
  toRemoteRepos,
  toSharedStoreInfo,
  toInstances,
  toNotification,
  toCloneProgress,
} from './loreParsers';
import {
  ZERO_SIGNATURE,
  LoreStatus,
  LoreMergeState,
  LoreRevision,
  LoreCommitResult,
  LoreFileDiff,
  LoreDiffOptions,
  LoreBranchRef,
  LoreBranchDiff,
  LorePushResult,
  LoreSyncResult,
  LoreBranchOpResult,
  LoreLock,
  LoreMergeResult,
  LoreOperation,
  LoreRevisionDetail,
  LoreLink,
  LoreLayer,
  LoreTreeNode,
  LoreFileInfo,
  LoreFileHistoryEntry,
  LoreBlameRange,
  LoreBisectStep,
  LoreSharedStoreInfo,
  LoreMetadataEntry,
  LoreRemoteRepo,
  LoreUnmergeable,
  LoreInstance,
  LoreNotification,
} from './types';

/** Map an operation to its CLI command prefix for resolve/abort. */
const OP_PREFIX: Record<LoreOperation, string[]> = {
  'merge': ['branch', 'merge'],
  'revert': ['revision', 'revert'],
  'cherry-pick': ['revision', 'cherry-pick'],
};

/** Longest path list passed to one command, in characters (Windows allows 32k in total). */
const MAX_PATH_ARGS = 24000;

/** Split a path list into batches short enough for one command line. */
function pathBatches(paths: string[]): string[][] {
  const batches: string[][] = [];
  let size = Infinity;
  for (const p of paths) {
    if (size + p.length + 3 > MAX_PATH_ARGS) { batches.push([]); size = 0; }
    batches[batches.length - 1].push(p);
    size += p.length + 3; // quotes and a space
  }
  return batches;
}

/** An ignore/view rule matching exactly this path: anchored at the root, wildcards escaped. */
export function lorePathRule(relPath: string, isDir: boolean): string {
  const escaped = relPath.replace(/^\/+|\/+$/g, '').replace(/[\\*?[\]{},]/g, '\\$&');
  return `/${escaped}${isDir ? '/' : ''}`;
}

/**
 * Write `content` to a temp file (BOM-free) suitable for `--view`, and return its path.
 * A UTF-8 BOM silently breaks the view filter, so this always writes plain UTF-8.
 */
export function writeTempViewFile(content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lore-view-'));
  const file = path.join(dir, 'view');
  const trimmed = content.replace(/\s+$/, '');
  fs.writeFileSync(file, trimmed ? trimmed + '\n' : '', { encoding: 'utf8' });
  return file;
}

/** Remove a file made by writeTempViewFile. */
function removeTempViewFile(file: string): void {
  try { fs.rmSync(path.dirname(file), { recursive: true, force: true }); } catch { /* best effort */ }
}

/** Notified when a lore command starts/ends, for the busy/timing UI (mirrors GitAdapter). */
export interface LoreCommandStateCallback {
  (isRunning: boolean, id: number, command: string, startTime: number): void;
}

export interface LoreClientOptions {
  /** Absolute path to the lore executable (resolve from settings/PATH at construction). */
  bin?: string;
  commandStateCallback?: LoreCommandStateCallback | null;
}

interface RunOptions {
  /** Don't show the command in the busy UI. */
  skip?: boolean;
}

/**
 * Client for a single Lore working tree. NOT a GitAdapter — Lore gets its own UI and model.
 * Every command runs with cwd = repoPath so file-path args resolve correctly, and with `--json`
 * so results come from Lore's structured events rather than its display text.
 */
export class LoreClient {
  public readonly repoPath: string;
  public bin: string;
  public commandStateCallback: LoreCommandStateCallback | null;

  private _id = 0;
  private _pending = new Map<number, string>();
  /** Branch ID → name, learned from branch listings. Revisions refer to branches by ID. */
  private _branchNames = new Map<string, string>();
  /** User ID → name, for the users seen so far. Locks and notifications refer to users by ID. */
  private _userNames = new Map<string, string>();
  /** The logged-in user's ID; undefined until asked for, null when there isn't one. */
  private _currentUser: string | null | undefined;

  constructor(repoPath: string, options: LoreClientOptions = {}) {
    this.repoPath = repoPath;
    this.bin = options.bin ?? 'lore';
    this.commandStateCallback = options.commandStateCallback ?? null;
  }

  // --- command-state plumbing (same shape/semantics as GitAdapter) ---

  private _start(command: string, startTime: number, skip = false): number {
    const id = this._id++;
    if (skip) return id;
    this._pending.set(id, command);
    setTimeout(() => this.commandStateCallback?.(true, id, command, startTime), 0);
    return id;
  }

  private _end(id: number, startTime: number, skip = false): void {
    if (skip) return;
    const delta = performance.now() - startTime;
    const command = this._pending.get(id) ?? '';
    if (command) {
      console.log(`[lore] ${command} (${(delta * 0.001).toFixed(2)}s)`);
      this._pending.delete(id);
    }
    setTimeout(() => this.commandStateCallback?.(false, id, command, delta), 0);
  }

  private async track<T>(argv: string[], opts: RunOptions, fn: () => Promise<T>): Promise<T> {
    const startTime = performance.now();
    const text = `lore ${argv.join(' ')}`;
    const id = this._start(text.length > 200 ? `${text.slice(0, 200)}…` : text, startTime, opts.skip);
    try {
      return await fn();
    } finally {
      this._end(id, startTime, opts.skip);
    }
  }

  /** Run a subcommand and return its events. */
  private json(argv: string[], opts: RunOptions = {}): Promise<LoreEvent[]> {
    return this.track(argv, opts, () => runLoreJson({ bin: this.bin, cwd: this.repoPath, argv }));
  }

  /** Run a subcommand whose text output is shown to the user as it is. */
  private text(argv: string[], opts: RunOptions = {}): Promise<LoreProcessResult> {
    return this.track(argv, opts, () => runLore({ bin: this.bin, cwd: this.repoPath, argv }));
  }

  /** Run a subcommand over a path list, in as many calls as the list needs. */
  private async onPaths(argv: string[], paths: string[]): Promise<void> {
    for (const batch of pathBatches(paths)) await this.json([...argv, '--', ...batch]);
  }

  private branchName = (id: string): string => this._branchNames.get(id) ?? id;

  /** Name of a branch, from its ID (the ID itself if the branch isn't known). */
  nameOfBranch(id: string): string { return this.branchName(id); }

  // --- typed operations ---

  /**
   * Repository status. Pass `scan: true` to walk the filesystem and refresh dirty flags
   * (this PERSISTS flags — a write). Without it, only already-dirty files are reported.
   */
  async status(opts: { scan?: boolean; skipNotification?: boolean } = {}): Promise<LoreStatus> {
    const argv = ['status'];
    if (opts.scan) argv.push('--scan');
    const status = toStatus(await this.json(argv, { skip: opts.skipNotification }));
    this._branchNames.set(status.branchId, status.branch);
    if (status.merge) status.merge = await this.pendingOperation(status.merge);
    return status;
  }

  /**
   * Work out which operation is pending. The status doesn't say, but Lore marks the staged
   * revision with the revision it's reverting or picking.
   */
  private async pendingOperation(merge: LoreMergeState): Promise<LoreMergeState> {
    try {
      const meta = new Map((await this.revisionMetadataGet()).map(e => [e.key, e.value]));
      const picked = meta.get('cherry-picked-from');
      if (picked) return { ...merge, operation: 'cherry-pick', incoming: picked };
      const reverted = meta.get('reverted-from');
      if (reverted) return { ...merge, operation: 'revert', incoming: reverted };
    } catch { /* keep the guess */ }
    return merge;
  }

  /** Stage one or more paths (relative to repo root). */
  async stage(paths: string[]): Promise<void> { await this.onPaths(['stage'], paths); }

  /** Unstage one or more paths. */
  async unstage(paths: string[]): Promise<void> { await this.onPaths(['unstage'], paths); }

  /** Commit the staged state. Returns the produced revision and what was stored. */
  async commit(message: string): Promise<LoreCommitResult | null> {
    return toCommitResult(await this.json(['commit', '--stats', '--', message]), this.branchName);
  }

  /** Revision history, newest first. `length` caps the number returned; `branch` scopes it. */
  async history(length?: number, branch?: string): Promise<LoreRevision[]> {
    const argv = ['history'];
    if (branch) argv.push('--branch', branch);
    if (length != null) argv.push(String(length));
    return toHistory(await this.json(argv, { skip: !!branch }), this.branchName);
  }

  /**
   * Union of revisions across the given branches (deduped by signature) — the data a revision
   * graph needs. Bounded by `perBranch` revisions per branch. Histories only follow the first
   * parent, so what was merged in is loaded too, for up to `maxMerges` merges.
   */
  async graphRevisions(branches: string[], perBranch = 200, maxMerges = 12): Promise<LoreRevision[]> {
    const seen = new Map<string, LoreRevision>();
    // A few at a time: each branch is its own process.
    for (let i = 0; i < branches.length; i += 4) {
      const lists = await Promise.all(branches.slice(i, i + 4).map(b => this.history(perBranch, b)));
      for (const r of lists.flat()) if (!seen.has(r.signature)) seen.set(r.signature, r);
    }
    for (let left = maxMerges; left > 0;) {
      const merged = [...seen.values()].sort((a, b) => (b.time ?? 0) - (a.time ?? 0))
        .flatMap(r => r.parents.slice(1)).filter(p => !seen.has(p)).slice(0, Math.min(4, left));
      if (!merged.length) break;
      left -= merged.length;
      const lists = await Promise.all(merged.map(async p =>
        toHistory(await this.json(['history', '--revision', p, '50'], { skip: true }), this.branchName)));
      for (const list of lists) {
        for (const r of list) {
          if (seen.has(r.signature)) break;
          seen.set(r.signature, r);
        }
      }
      if (merged.some(p => !seen.has(p))) break;
    }
    return [...seen.values()];
  }

  /**
   * Diff working tree against a committed revision (NOT staging-aware — Lore has no
   * diff --cached; the diff is identical whether or not a path is staged).
   * @param paths path filter; empty for the whole tree. A moved file needs both of its paths.
   * @param sourceRevision optional base revision signature (defaults to current revision).
   */
  async diff(paths: string[], sourceRevision?: string, targetRevision?: string, options: LoreDiffOptions = {}): Promise<LoreFileDiff[]> {
    if (sourceRevision === ZERO_SIGNATURE && targetRevision)
      return Promise.all([...new Set(paths)].map(p => this.newFileDiff(p, targetRevision)));
    const argv = ['diff'];
    if (sourceRevision) argv.push('--source', sourceRevision);
    if (targetRevision) argv.push('--target', targetRevision);
    if (options.ignoreWhitespace) argv.push('--ignore-space-change', '--ignore-space-at-eol');
    if (paths.length) argv.push('--', ...new Set(paths));
    return toDiff(await this.json(argv, { skip: true }));
  }

  /** A file as an addition. Lore can't diff the first revision, since there's nothing before it. */
  private async newFileDiff(relPath: string, revision: string): Promise<LoreFileDiff> {
    const base64 = await this.readFileAtRevisionBase64(relPath, revision);
    if (base64 == null) throw new Error(`${relPath} can't be shown: it's too large, or it couldn't be read from this revision.`);
    const content = Buffer.from(base64, 'base64');
    if (content.includes(0)) return { path: relPath, change: 'added', hunks: '', binary: true };
    const lines = content.toString('utf8').split('\n');
    const complete = lines[lines.length - 1] === '';
    if (complete) lines.pop();
    const body = lines.map(line => `+${line}\n`).join('');
    const hunks = lines.length ? `@@ -0,0 +1,${lines.length} @@\n${body}${complete ? '' : '\\ No newline at end of file\n'}` : '';
    return { path: relPath, change: 'added', hunks };
  }

  /** Same as diff() but returns renderer-ready unified diff text for diff2html. */
  async diffText(paths: string[], sourceRevision?: string, targetRevision?: string, options?: LoreDiffOptions): Promise<string> {
    return diffToText(await this.diff(paths, sourceRevision, targetRevision, options));
  }

  private async branches(argv: string[]): Promise<LoreBranchRef[]> {
    const list = toBranches(await this.json(argv, { skip: true }));
    for (const b of list) this._branchNames.set(b.id, b.name);
    return list;
  }

  /** Branches in this working copy. */
  async localBranches(): Promise<LoreBranchRef[]> { return this.branches(['branch', 'list']); }

  /** Branches on the server. */
  async remoteBranches(): Promise<LoreBranchRef[]> { return this.branches(['branch', 'list', '--remote']); }

  /** Create a new branch at the current revision (and switch to it, as Lore does). */
  async createBranch(name: string): Promise<LoreBranchOpResult> {
    return toBranchCreate(await this.json(['branch', 'create', '--', name]), name);
  }

  /**
   * Create a branch starting at an earlier revision of the current branch, and switch to it.
   * Lore creates branches at the revision the working copy is on, so this syncs there first.
   */
  async createBranchAt(name: string, revision: string): Promise<LoreBranchOpResult> {
    const { branch } = await this.status({ skipNotification: true });
    await this.sync({ revision: `${branch}@${revision}` });
    return this.createBranch(name);
  }

  /** Switch the working tree to another branch. */
  async switchBranch(name: string): Promise<LoreBranchOpResult> {
    return toBranchSwitch(await this.json(['branch', 'switch', '--', name]), name);
  }

  /** Reset a branch's local latest pointer to a revision (defaults to the current branch). */
  async branchReset(revision: string, branch?: string): Promise<void> {
    const argv = ['branch', 'reset', revision];
    if (branch) argv.push('--branch', branch);
    await this.json(argv);
  }

  /** Protect a branch from direct pushes. */
  async branchProtect(branch: string): Promise<void> { await this.json(['branch', 'protect', branch]); }
  /** Remove push protection from a branch. */
  async branchUnprotect(branch: string): Promise<void> { await this.json(['branch', 'unprotect', branch]); }
  /** Archive a branch (Lore's reversible "delete"). */
  async branchArchive(branch: string): Promise<void> { await this.json(['branch', 'archive', branch]); }

  /**
   * Diff two branches via their common ancestor: the changes in `source` that are NOT in `target`.
   * Files changed on both sides are marked `conflicted`.
   */
  async branchDiff(target: string, source: string): Promise<LoreBranchDiff> {
    return toBranchDiff(await this.json(['branch', 'diff', target, '--source', source]), target, source);
  }

  // --- Metadata (branch + revision key/value attributes) ---

  /** Read a branch's metadata (defaults to the current branch). Includes intrinsic keys. */
  async branchMetadataGet(branch?: string): Promise<LoreMetadataEntry[]> {
    const argv = ['branch', 'metadata', 'get'];
    if (branch) argv.push('--branch', branch);
    return toMetadata(await this.json(argv, { skip: true }));
  }

  /** Set key/value pairs on a branch's metadata. */
  async branchMetadataSet(branch: string, pairs: [string, string][]): Promise<void> {
    if (pairs.length) await this.json(['branch', 'metadata', 'set', '--branch', branch, '--', ...pairs.flat()]);
  }

  /** Clear specific keys from a branch's metadata. */
  async branchMetadataClear(branch: string, keys: string[]): Promise<void> {
    if (keys.length) await this.json(['branch', 'metadata', 'clear', '--branch', branch, '--', ...keys]);
  }

  /** Read a revision's metadata (defaults to the staged revision). */
  async revisionMetadataGet(revision?: string): Promise<LoreMetadataEntry[]> {
    const argv = ['revision', 'metadata', 'get'];
    if (revision) argv.push('--revision', revision);
    const entries = toMetadata(await this.json(argv, { skip: true }));
    return entries.map(e => (e.key === 'branch' ? { ...e, value: this.branchName(e.value) } : e));
  }

  /** Set key/value pairs on the STAGED revision's metadata (only the staged revision is editable). */
  async revisionMetadataSet(pairs: [string, string][]): Promise<void> {
    if (pairs.length) await this.json(['revision', 'metadata', 'set', '--', ...pairs.flat()]);
  }

  /** Clear all metadata from the STAGED revision (the CLI has no per-key clear for revisions). */
  async revisionMetadataClear(): Promise<void> { await this.json(['revision', 'metadata', 'clear']); }

  /** Read repository-level metadata (includes intrinsic keys like name/creator/created). */
  async repositoryMetadataGet(): Promise<LoreMetadataEntry[]> {
    return toMetadata(await this.json(['repository', 'metadata', 'get'], { skip: true }));
  }
  /** Set key/value pairs on the repository's metadata. */
  async repositoryMetadataSet(pairs: [string, string][]): Promise<void> {
    if (pairs.length) await this.json(['repository', 'metadata', 'set', '--', ...pairs.flat()]);
  }
  /** Clear specific keys from the repository's metadata. */
  async repositoryMetadataClear(keys: string[]): Promise<void> {
    if (keys.length) await this.json(['repository', 'metadata', 'clear', '--', ...keys]);
  }

  /** Read a file's metadata (defaults to the current revision; pass `revision` for an older one). */
  async fileMetadataGet(filePath: string, revision?: string): Promise<LoreMetadataEntry[]> {
    const argv = ['file', 'metadata', 'get'];
    if (revision) argv.push('--revision', revision);
    return toMetadata(await this.json([...argv, '--', filePath], { skip: true }));
  }
  /** Set key/value pairs on a STAGED file's metadata (only staged files are editable). */
  async fileMetadataSet(filePath: string, pairs: [string, string][]): Promise<void> {
    if (pairs.length) await this.json(['file', 'metadata', 'set', '--', filePath, ...pairs.flat()]);
  }
  /** Clear all metadata from a STAGED file (no per-key clear for files). */
  async fileMetadataClear(filePath: string): Promise<void> { await this.json(['file', 'metadata', 'clear', '--', filePath]); }

  /** Find revision signatures by metadata key (optionally a value), or by revision number. */
  async revisionFindByMetadata(key: string, value?: string): Promise<string[]> {
    const argv = ['revision', 'find', 'metadata', '--', key];
    if (value) argv.push(value);
    return toFoundRevisions(await this.json(argv, { skip: true }));
  }
  async revisionFindByNumber(n: number): Promise<string[]> {
    return toFoundRevisions(await this.json(['revision', 'find', 'number', String(n)], { skip: true }));
  }

  // --- File dependencies (per-file dependency graph) ---

  /** List a file's dependencies (or, with `reverse`, its dependents). `recursive` follows edges. */
  async dependencyList(filePath: string, opts: { reverse?: boolean; recursive?: boolean } = {}): Promise<string[]> {
    const argv = ['file', 'dependency', 'list'];
    if (opts.reverse) argv.push('--reverse');
    if (opts.recursive) argv.push('--recursive');
    return toDependencies(await this.json([...argv, '--', filePath], { skip: true }));
  }

  /** Add dependency edges from `source` to one or more files. */
  async dependencyAdd(source: string, deps: string[]): Promise<void> {
    if (deps.length) await this.json(['file', 'dependency', 'add', '--', source, ...deps]);
  }

  /** Remove dependency edges from `source` to one or more files. */
  async dependencyRemove(source: string, deps: string[]): Promise<void> {
    if (deps.length) await this.json(['file', 'dependency', 'remove', '--', source, ...deps]);
  }

  // --- Notifications ---

  /**
   * Listen for repository events (pushes, locks, new branches) for `seconds`, reporting each one
   * as it arrives. Resolves when the time is up or `signal` aborts, and rejects when the server
   * can't be reached. `onReady` is called once the server has accepted the subscription.
   */
  async subscribe(seconds: number, onEvent: (event: LoreNotification) => void, signal?: AbortSignal, onReady?: () => void): Promise<void> {
    await runLoreStreaming({
      bin: this.bin,
      cwd: this.repoPath,
      argv: ['notification', 'subscribe', String(seconds)],
      json: true,
      signal,
      onLine: (line) => {
        const event = parseLoreEvent(line);
        if (!event) return;
        if (event.tagName === 'notificationSubscribed') onReady?.();
        const notification = toNotification(event, Date.now());
        if (notification) onEvent(notification);
      },
    });
  }

  // --- Merge, revert, cherry-pick ---

  private async startOperation(argv: string[]): Promise<LoreMergeResult> {
    const result = toMergeResult(await this.json(argv));
    if (result.hasConflicts) {
      result.conflicted = (await this.status({ skipNotification: true })).conflicted.map(f => f.path);
    }
    return result;
  }

  /**
   * Merge `branch` INTO `target`, the current branch. Does nothing when it has no changes to
   * bring in. Auto-commits when there are no conflicts; otherwise
   * stops with a pending merge (resolve conflicts, then commit).
   */
  async mergeStart(target: string, branch: string, message?: string): Promise<LoreMergeResult> {
    // Lore would commit an empty merge.
    if (!(await this.branchDiff(target, branch)).files.length) {
      return { conflicted: [], committed: false, hasConflicts: false };
    }
    return this.startOperation(['branch', 'merge', 'start', ...(message ? [`--message=${message}`] : []), '--', branch]);
  }

  /** Revert a revision from the current state. Auto-commits when there are no conflicts. */
  async revert(revision: string): Promise<LoreMergeResult> {
    return this.startOperation(['revision', 'revert', revision]);
  }

  /** Cherry-pick a revision onto the current state. Auto-commits when there are no conflicts. */
  async cherryPick(revision: string): Promise<LoreMergeResult> {
    return this.startOperation(['revision', 'cherry-pick', revision]);
  }

  /**
   * Resolve conflicted paths for a pending operation (merge/revert/cherry-pick), optionally
   * taking 'mine' or 'theirs' wholesale. The operation comes from `status.merge.operation`.
   */
  async conflictResolve(operation: LoreOperation, paths: string[], side?: 'mine' | 'theirs'): Promise<void> {
    await this.onPaths([...OP_PREFIX[operation], 'resolve', ...(side ? [side] : [])], paths);
  }

  /** Abort a pending operation (merge/revert/cherry-pick), restoring the pre-operation state. */
  async conflictAbort(operation: LoreOperation): Promise<void> {
    await this.json([...OP_PREFIX[operation], 'abort']);
  }

  /** Amend the latest commit's message. */
  async amend(message: string): Promise<LoreCommitResult | null> {
    return toCommitResult(await this.json(['revision', 'amend', '--', message]), this.branchName);
  }

  /** Revision detail (message + changed files) via `revision info --delta`. */
  async revisionInfo(revision?: string): Promise<LoreRevisionDetail | null> {
    const argv = ['revision', 'info', '--delta'];
    if (revision) argv.push(revision);
    return toRevisionDetail(await this.json(argv, { skip: true }), this.branchName);
  }

  /**
   * Record a file that was moved on disk as a move.
   *
   * Lore gets a move wrong when a scan has already reported the destination as a new file: it
   * records the destination as deleted too, and after unstaging, neither file can be reset. So the
   * file goes back for a moment, for a scan to forget the new path.
   */
  async stageMove(from: string, to: string): Promise<void> {
    const source = path.join(this.repoPath, from), dest = path.join(this.repoPath, to);
    if (fs.existsSync(dest) && !fs.existsSync(source)) {
      fs.mkdirSync(path.dirname(source), { recursive: true });
      fs.renameSync(dest, source);
      try {
        await this.json(['status', '--scan', '--', from, to]);
      } finally {
        fs.renameSync(source, dest);
      }
    }
    await this.json(['stage', 'move', '--', from, to]);
  }

  // --- Lore-centric: repository tree + per-file (asset) history ---

  /** The repository tree (from `repository dump`). `path`/`maxDepth` scope it for lazy loading. */
  async tree(dirPath?: string, maxDepth?: number): Promise<LoreTreeNode[]> {
    const argv = ['repository', 'dump'];
    if (dirPath) argv.push(`--path=${dirPath}`);
    if (maxDepth != null) argv.push('--max-depth', String(maxDepth));
    return toTree(await this.json(argv, { skip: true }));
  }

  /** Metadata for a single file/dir (from `file info`). */
  async fileInfo(filePath: string): Promise<LoreFileInfo | null> {
    return toFileInfo(await this.json(['file', 'info', '--', filePath], { skip: true }));
  }

  /** Revision history of a single file/asset (from `file history`), newest first. */
  async fileHistory(filePath: string): Promise<LoreFileHistoryEntry[]> {
    return toFileHistory(await this.json(['file', 'history', '--', filePath], { skip: true }));
  }

  /** Who last changed each line of a file, local edits included (from `file audit`). */
  async blame(filePath: string): Promise<LoreBlameRange[]> {
    return toBlame(await this.json(['file', 'audit', '--max-revisions', '0', '--', filePath], { skip: true }));
  }

  // --- Unmergeable files: ones two people can't edit at once, so they should be locked ---

  /** Whether each path is unmergeable, and whether its own setting or the repository's decided it. */
  async unmergeable(paths: string[]): Promise<LoreUnmergeable[]> {
    const out: LoreUnmergeable[] = [];
    for (const batch of pathBatches(paths)) {
      out.push(...toUnmergeable(await this.json(['file', 'unmergeable', 'show', '--', ...batch], { skip: true })));
    }
    return out;
  }

  /**
   * Set files' own mergeability ('set' = unmergeable, 'clear' = mergeable), or hand the decision
   * back to the repository's extension list ('auto'). Stages the files.
   */
  async setUnmergeable(paths: string[], decision: 'set' | 'clear' | 'auto'): Promise<void> {
    await this.onPaths(['file', 'unmergeable', decision], paths);
  }

  // --- Working files ---

  /** Read a working-tree file's text content (relative path). */
  readWorkingFile(relPath: string): string {
    return fs.readFileSync(path.join(this.repoPath, relPath), 'utf8');
  }

  /** Write a working-tree file's text content (relative path), BOM-free. */
  writeWorkingFile(relPath: string, content: string): void {
    fs.writeFileSync(path.join(this.repoPath, relPath), content, { encoding: 'utf8' });
  }

  /** Append a gitignore-style pattern to `.loreignore` (created if needed), deduped and BOM-free. */
  addToIgnore(pattern: string): void {
    const file = path.join(this.repoPath, '.loreignore');
    let content = '';
    try { content = fs.readFileSync(file, 'utf8'); } catch { /* no .loreignore yet */ }
    if (content.charCodeAt(0) === 0xfeff) content = content.slice(1); // strip any BOM
    if (content.split(/\r?\n/).includes(pattern)) return; // already ignored
    if (content && !content.endsWith('\n')) content += '\n';
    content += pattern + '\n';
    fs.writeFileSync(file, content, { encoding: 'utf8' });
  }

  /** Ignore exactly this file or folder. */
  ignorePath(relPath: string, isDir: boolean): void {
    this.addToIgnore(lorePathRule(relPath, isDir));
  }

  /** Heuristic: does the file look binary? (a NUL byte in the first 8 KB). */
  isProbablyBinary(relPath: string): boolean {
    try {
      const fd = fs.openSync(path.join(this.repoPath, relPath), 'r');
      try {
        const buf = Buffer.alloc(8192);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
        return false;
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  }

  /** Delete a working-tree file from disk (relative path). */
  deleteWorkingFile(relPath: string): void {
    fs.rmSync(path.join(this.repoPath, relPath), { force: true });
  }

  /**
   * Read a file's bytes at a specific revision as base64 (for old-vs-new media diffs). Exports
   * via `file write … --output <temp>`, reads it, and cleans up. Null on failure/too big.
   */
  async readFileAtRevisionBase64(relPath: string, revision: string, maxBytes = 16 * 1024 * 1024): Promise<string | null> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lore-rev-'));
    const out = path.join(dir, 'blob');
    try {
      await this.json(['file', 'write', `--path=${relPath}`, '--revision', revision, '--output', out], { skip: true });
      const stat = fs.statSync(out);
      if (stat.size > maxBytes) return null;
      return fs.readFileSync(out).toString('base64');
    } catch {
      return null;
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  /**
   * True when `relPath` is materialized on disk in the working tree. In a sparse or bare clone
   * many tree paths exist in the revision tree (so they appear in the Files view) but are not
   * fetched locally; this distinguishes those from genuinely present files.
   */
  isFetched(relPath: string): boolean {
    return fs.existsSync(path.join(this.repoPath, relPath));
  }

  /**
   * Read a single file's text content at a specific revision (via `file write`), without
   * materializing it into the working tree. Used to preview un-fetched files. Null on failure.
   */
  async readFileAtRevisionText(relPath: string, revision: string, maxBytes = 2 * 1024 * 1024): Promise<string | null> {
    const b64 = await this.readFileAtRevisionBase64(relPath, revision, maxBytes);
    return b64 == null ? null : Buffer.from(b64, 'base64').toString('utf8');
  }

  /** Read a working-tree file as base64 (for asset/image previews). Null if missing/too big. */
  readWorkingFileBase64(relPath: string, maxBytes = 8 * 1024 * 1024): string | null {
    try {
      const full = path.join(this.repoPath, relPath);
      const stat = fs.statSync(full);
      if (stat.size > maxBytes) return null;
      return fs.readFileSync(full).toString('base64');
    } catch {
      return null;
    }
  }

  // --- Remote ---

  /** Push local commits to the remote. */
  async push(branch?: string): Promise<LorePushResult> {
    return toPushResult(await this.json(branch ? ['push', '--', branch] : ['push']), branch ?? '');
  }

  /**
   * Synchronize working state. With no options, pulls the latest remote revision. Pass
   * `revision` to sync to a specific revision, and `reset` to discard local modifications
   * to match the incoming revision (used by "Reset to server").
   */
  async sync(opts: { revision?: string; reset?: boolean } = {}): Promise<LoreSyncResult> {
    const argv = ['sync'];
    if (opts.revision) argv.push(opts.revision);
    if (opts.reset) argv.push('--reset');
    return toSyncResult(await this.json(argv));
  }

  /**
   * Run one bisect step between `start` (last known good, exclusive) and `end` (first known bad,
   * inclusive). Both accept `@N` revision numbers or signatures. This syncs the working tree to
   * the midpoint; inspect the result and call again with `ifContains`/`ifClean` until `complete`.
   */
  async bisect(start: string, end: string): Promise<LoreBisectStep> {
    return toBisectStep(await this.json(['revision', 'bisect', '--start', start, '--end', end]));
  }

  /** Discard local changes to the given paths (revert to the committed revision). */
  async discard(paths: string[]): Promise<void> { await this.onPaths(['reset'], paths); }

  // --- Repository ---

  /** Run a full garbage-collection pass on the local store. */
  async gc(): Promise<void> { await this.json(['repository', 'gc']); }

  /** Verify local repository state consistency. Returns the report's text. */
  async verify(): Promise<string> { return (await this.text(['repository', 'verify', 'state'])).stdout; }

  /** Repository info (id, remote URL, default branch, creator/created), as text. */
  async repositoryInfo(): Promise<string> { return (await this.text(['repository', 'info'], { skip: true })).stdout; }

  /** Rename the repository on the server. Existing clones keep working (they refer to its ID). */
  async renameRepository(name: string): Promise<void> {
    await this.json(['repository', 'rename', `--name=${name}`]);
  }

  /** List the registered instances (working copies) of this repository on this machine. */
  async instances(): Promise<LoreInstance[]> {
    return toInstances(await this.json(['repository', 'instance', 'list'], { skip: true }));
  }

  /**
   * Clone this working copy, local changes included, to a new folder. Instant on filesystems that
   * can share data blocks; elsewhere Lore refuses (LoreErrorCode.NotSupported) unless `allowCopy`
   * lets it copy every file.
   */
  async cloneInstance(targetPath: string, allowCopy = false): Promise<void> {
    await this.json(['repository', 'instance', 'clone', ...(allowCopy ? ['--allow-copy'] : []), '--', targetPath]);
  }

  /** The repository's server URL, read from .lore/config.toml (or null if not found). */
  serverUrl(): string | null {
    try {
      const txt = fs.readFileSync(path.join(this.repoPath, '.lore', 'config.toml'), 'utf8');
      const m = txt.match(/lores?:\/\/[^\s"']+/);
      return m ? m[0] : null;
    } catch {
      return null;
    }
  }

  /** Remove the stored login for this repository's server. */
  async logout(): Promise<void> {
    await this.json(['auth', 'logout']);
    this._currentUser = undefined;
  }

  /** Forget who is logged in, after logging in as someone. */
  resetUser(): void { this._currentUser = undefined; }

  // --- Lore-native: file locks (Perforce-style exclusive checkout) ---

  /** Current file locks, on every branch. */
  async locks(): Promise<LoreLock[]> {
    const locks = toLocks(await this.json(['lock', 'query'], { skip: true }));
    const owners = [...new Set(locks.map(l => l.owner))].filter(id => id && id !== '<unknown>');
    if (!owners.length) return locks;
    await this.loadUsers(owners);
    return locks.map(l => ({
      ...l,
      owner: this.nameOfUser(l.owner),
      mine: this._currentUser ? l.owner === this._currentUser : undefined,
    }));
  }

  /** Look up the names of users not seen before, and who is logged in. Best effort. */
  private async loadUsers(ids: string[]): Promise<void> {
    const lookUp = (argv: string[]) => this.json(['auth', 'info', ...argv], { skip: true }).then(toUsers, () => new Map<string, string>());
    if (this._currentUser === undefined) {
      const [self] = await lookUp([]);
      this._currentUser = self ? self[0] : null;
      if (self) this._userNames.set(self[0], self[1]);
    }
    const unknown = ids.filter(id => !this._userNames.has(id));
    if (!unknown.length) return;
    const names = await lookUp(['--', ...unknown]);
    for (const id of unknown) this._userNames.set(id, names.get(id) ?? id);
  }

  /** Name of a user, from their ID (the ID itself if the name isn't known). */
  nameOfUser(id: string): string { return this._userNames.get(id) ?? id; }

  /** Acquire an exclusive lock on one or more paths. */
  async lockAcquire(paths: string[]): Promise<void> { await this.onPaths(['lock', 'acquire'], paths); }

  /** Release a lock on one or more paths. */
  async lockRelease(paths: string[]): Promise<void> { await this.onPaths(['lock', 'release'], paths); }

  // --- Lore-native: links (sub-repo mounts) & layers (overlays) ---

  /** List links (sub-repo mounts). Empty when none. */
  async links(): Promise<LoreLink[]> {
    return toLinks(await this.json(['link', 'list'], { skip: true }));
  }

  /** Mount a sub-repository as a link. `sourcePath` defaults to the repo root. */
  async linkAdd(linkPath: string, url: string, sourcePath = '/', pin?: string): Promise<void> {
    await this.json(['link', 'add', ...(pin ? ['--pin', pin] : []), '--', linkPath, url, sourcePath]);
  }

  /** Remove a link at the given mount path. */
  async linkRemove(linkPath: string): Promise<void> {
    await this.json(['link', 'remove', '--', linkPath]);
  }

  /** Re-pin a link to a new branch or revision (defaults to the latest on the current branch). */
  async linkUpdate(linkPath: string, pin?: string): Promise<void> {
    await this.json(['link', 'update', ...(pin ? ['--pin', pin] : []), '--', linkPath]);
  }

  /** List layers (local overlays). Empty when none. */
  async layers(): Promise<LoreLayer[]> {
    return toLayers(await this.json(['layer', 'list'], { skip: true }));
  }

  /**
   * Add a repository (its name or ID, or its lore:// URL) as a layer (overlay) at `layerPath`.
   * `metadata` matches revisions by a metadata key.
   */
  async layerAdd(layerPath: string, repository: string, sourcePath = '/', metadata?: string): Promise<void> {
    // Lore looks layers up by name on this repository's server, and finds nothing for a URL.
    const name = repository.replace(/^lores?:\/\/[^/]+\/+/i, '').replace(/\/+$/, '');
    await this.json(['layer', 'add', ...(metadata ? ['--metadata', metadata] : []), '--', layerPath, name, sourcePath]);
  }

  /** Remove a layer at the given path. */
  async layerRemove(layerPath: string, repository?: string): Promise<void> {
    await this.json(['layer', 'remove', '--', layerPath, ...(repository ? [repository] : [])]);
  }

  // --- Lore-native: sparse view filter (gitignore-style exclusion) ---

  /** The active sparse view filter (`.lore/view`), or null for a full checkout. */
  async readView(): Promise<string | null> {
    try {
      const text = fs.readFileSync(path.join(this.repoPath, '.lore', 'view'), 'utf8');
      return text.trim() ? text : null;
    } catch {
      return null;
    }
  }

  /**
   * Change the sparse view filter: fetches the files entering the view and removes the ones
   * leaving it, staying on the current revision. Lore refuses, changing nothing, if that would
   * remove a file with local edits. An empty filter checks out everything.
   */
  async applyView(content: string): Promise<void> {
    const status = await this.status({ skipNotification: true });
    if (status.staged.length || status.conflicted.length) {
      throw new Error('The sparse view can\'t change while files are staged. Commit or unstage them first.');
    }
    const file = writeTempViewFile(content);
    try {
      // Without a revision the sync would also move to the latest one. Name the branch too: a
      // bare signature moves to the branch the revision was made on.
      await this.json(['sync', `${status.branch}@${status.local.signature}`, '--view', file]);
    } finally {
      removeTempViewFile(file);
    }
  }

  /**
   * Fetch files to disk that the sparse view left out (or that are missing), without touching
   * any file that's already there. Returns the number of files fetched.
   */
  async checkOut(relPath: string, isDir: boolean): Promise<number> {
    const missing = async () => (isDir ? (await this.tree(relPath)).filter(n => !n.isDir).map(n => n.path) : [relPath])
      .filter(p => !this.isFetched(p));
    const before = await missing();
    if (!before.length) return 0;

    const view = await this.readView();
    if (view != null) {
      // A view written in full can still leave out part of this path further down, so the rule
      // goes last: the last matching rule wins.
      const rule = `!${lorePathRule(relPath, isDir)}`;
      const lines = view.split(/\r?\n/).filter(l => l.trim() !== rule);
      await this.applyView([...lines.join('\n').trimEnd().split('\n'), rule].join('\n'));
    }
    // Files the view includes can still be missing: a bare clone has none, or they were deleted.
    const rest = await missing();
    if (rest.length) await this.discard(rest);
    return before.length - (await missing()).length;
  }
}

/** Is this failure Lore refusing an operation the platform can't do (e.g. a block-sharing clone)? */
export function isLoreNotSupported(err: unknown): boolean {
  return err instanceof LoreCommandError && err.code === LoreErrorCode.NotSupported;
}

/**
 * Create a brand-new Lore repository at `repoPath` pointing at `url` (e.g.
 * lore://host:port/name). Creates the target directory if needed.
 */
export async function createLoreRepository(
  bin: string,
  repoPath: string,
  url: string,
  options: { description?: string } = {},
): Promise<void> {
  fs.mkdirSync(repoPath, { recursive: true });
  const argv = ['repository', 'create', url, '--repository', repoPath];
  if (options.description) argv.push(`--description=${options.description}`);
  await runLoreJson({ bin, cwd: repoPath, argv });
}

export interface LoreCloneOptions {
  /** Sparse view filter text; empty for a full checkout. */
  view?: string;
  branch?: string;
  bare?: boolean;
  useSharedStore?: boolean;
}

/**
 * Clone a Lore repository from `url` into `<parentFolder>/<name>`, reporting progress as it
 * runs. Resolves with the local path.
 */
export async function cloneLoreRepository(
  bin: string,
  parentFolder: string,
  url: string,
  name: string,
  options: LoreCloneOptions = {},
  onProgress?: (progress: { stage: string; percent: number }) => void,
): Promise<string> {
  fs.mkdirSync(parentFolder, { recursive: true });
  const target = path.join(parentFolder, name);
  const view = options.view?.trim() ? writeTempViewFile(options.view) : null;
  const argv = ['repository', 'clone', url, target];
  if (view) argv.push('--view', view);
  if (options.branch) argv.push('--branch', options.branch);
  if (options.bare) argv.push('--bare');
  if (options.useSharedStore) argv.push('--use-shared-store');
  try {
    await runLoreStreaming({
      bin, cwd: parentFolder, argv, json: true,
      onLine: (line) => {
        const event = parseLoreEvent(line);
        const progress = event && toCloneProgress(event);
        if (progress) onProgress?.(progress);
      },
    });
  } finally {
    if (view) removeTempViewFile(view);
  }
  return target;
}

/**
 * List the repositories hosted on a Lore server. `serverUrl` is the bare server URL
 * (e.g. `lore://host:port`) with no repo path. Returns an empty array when the server hosts
 * none; throws when the server can't be reached.
 */
export async function listRemoteRepositories(bin: string, serverUrl: string): Promise<LoreRemoteRepo[]> {
  return toRemoteRepos(await runLoreJson({ bin, cwd: os.homedir(), argv: ['repository', 'list', serverUrl] }));
}

// --- Lore-native: shared store (one on-disk content store backing many worktrees) ---

/**
 * Create a shared store backing `remoteUrl` (e.g. lore://host:port). With `makeDefault` (the CLI
 * default) it becomes the global default used by `clone --use-shared-store`.
 */
export async function sharedStoreCreate(
  bin: string,
  remoteUrl: string,
  options: { path?: string; makeDefault?: boolean } = {},
): Promise<void> {
  const argv = ['shared-store', 'create', remoteUrl];
  if (options.path) argv.push('--path', options.path);
  if (options.makeDefault != null) argv.push('--make-default', String(options.makeDefault));
  await runLoreJson({ bin, cwd: os.homedir(), argv });
}

/** Read the global shared-store configuration (`shared-store info`). */
export async function sharedStoreInfo(bin: string): Promise<LoreSharedStoreInfo> {
  return toSharedStoreInfo(await runLoreJson({ bin, cwd: os.homedir(), argv: ['shared-store', 'info'], throwOnError: false }));
}

/** Toggle whether clones use the shared store automatically (`shared-store set-use-automatically`). */
export async function sharedStoreSetUseAutomatically(bin: string, enabled: boolean): Promise<void> {
  await runLoreJson({ bin, cwd: os.homedir(), argv: ['shared-store', 'set-use-automatically', String(enabled)] });
}

// --- Authentication ---

/**
 * Log the CLI in to a server through the browser; Lore stores the login for later commands.
 * `onMessage` gets each line the CLI prints (it includes a URL to visit if no browser opens).
 * Aborting `signal` gives up waiting for the browser.
 */
export async function loreLogin(bin: string, remoteUrl: string, onMessage?: (line: string) => void, signal?: AbortSignal): Promise<void> {
  await runLoreStreaming({ bin, cwd: os.homedir(), argv: ['login', remoteUrl], onLine: onMessage, signal });
}
