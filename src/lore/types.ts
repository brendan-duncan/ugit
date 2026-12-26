// Lore-native types. Deliberately NOT modeled on GitAdapter — Lore is its own VCS
// (centralized, revision-numbered, sparse-by-default). See docs/lore.md.

/** Identity of a Lore revision: a monotonically increasing number plus a content-hash signature. */
export interface LoreRevisionRef {
  /** Revision number (1, 2, 3, …). 0 means "no revision yet". */
  number: number;
  /** 64-char BLAKE3 signature, or all-zeros when there is no revision. */
  signature: string;
}

/** All-zero signature Lore prints when a revision pointer is empty. */
export const ZERO_SIGNATURE = '0'.repeat(64);

/** The kind of change to a file. */
export type LoreChangeType = 'added' | 'modified' | 'deleted' | 'moved' | 'copied' | 'unknown';

/** Which `status` section a change appeared under. */
export type LoreChangeSection = 'untracked' | 'unstaged' | 'staged' | 'conflict';

export interface LoreFileChange {
  /** Path relative to the repository root. Directories end in a slash. */
  path: string;
  /** Original path, for moves/copies. */
  from?: string;
  /** Normalized change type. */
  change: LoreChangeType;
  /** One-letter code: A(dded), M(odified), D(eleted), R(enamed), C(opied). */
  code: string;
  /** Section the row came from; `staged` rows are staged, the rest are not. */
  section: LoreChangeSection;
  /** True for a file that conflicts (in a pending merge, or between two diffed branches). */
  conflicted?: boolean;
}

/** A pending conflict-capable operation. */
export type LoreOperation = 'merge' | 'revert' | 'cherry-pick';

/** A merge, revert or cherry-pick that stopped on conflicts and hasn't been committed yet. */
export interface LoreMergeState {
  inProgress: boolean;
  /** Which operation is pending — drives which resolve/abort subcommand the UI uses. */
  operation: LoreOperation;
  /** The revision being merged in, reverted or picked, when known. */
  incoming?: string;
}

/**
 * Local-vs-remote relationship of the current branch. `no-remote` means the branch hasn't been
 * pushed; `offline` and `unauthorized` mean the remote's state couldn't be read.
 */
export type LoreSyncState = 'in-sync' | 'ahead' | 'behind' | 'diverged' | 'no-remote' | 'offline' | 'unauthorized';

export interface LoreStatus {
  /** Repository ID. */
  repositoryId: string;
  /** Current branch name. */
  branch: string;
  /** Current branch ID. */
  branchId: string;
  /** The revision the working copy is on. */
  local: LoreRevisionRef;
  /** The branch's latest local revision. Differs from `local` after syncing to an older one. */
  latest: LoreRevisionRef;
  /** Remote branch head revision. */
  remote: LoreRevisionRef;
  /** Relationship of local to remote. */
  syncState: LoreSyncState;
  /** Revisions to push (at least 1 when the branch has any, exact unless it has diverged). */
  ahead: number;
  /** Revisions to sync, counted the same way. */
  behind: number;
  /** Files staged for commit. */
  staged: LoreFileChange[];
  /** Files changed but not staged — untracked (new) + modified-not-staged. */
  unstaged: LoreFileChange[];
  /** Files in an unresolved merge conflict. */
  conflicted: LoreFileChange[];
  /** Set when a merge, revert or cherry-pick is waiting to be resolved and committed. */
  merge?: LoreMergeState;
  /** True when there are no changes. */
  clean: boolean;
}

/** Result of a merge, revert or cherry-pick: committed when clean, stopped when it conflicts. */
export interface LoreMergeResult {
  /** Paths left in conflict. */
  conflicted: string[];
  /** True when it auto-committed (no conflicts). */
  committed: boolean;
  /** True when it stopped on conflicts. */
  hasConflicts: boolean;
  /** The revision it committed. */
  revision?: LoreRevisionRef;
}

export interface LoreRevision {
  number: number;
  signature: string;
  /** Parent signature, when present (absent on the first revision). First of `parents`. */
  parent?: string;
  /** All parent signatures. A merge revision has two. */
  parents: string[];
  /** Name of the branch the revision was made on (its ID if the branch isn't known here). */
  branch: string;
  /** Commit time in milliseconds since the epoch (0 if unknown). */
  time: number;
  /** Commit time, formatted for display. */
  date: string;
  /** Who made the revision, or '' when the server has no identities. */
  author: string;
  /** Commit message (may be multi-line). */
  message: string;
}

/** What a commit stored (from `commit --stats`). */
export interface LoreCommitStats {
  added: number;
  modified: number;
  deleted: number;
  moved: number;
  /** Total size of the committed files. */
  fileBytes: number;
  /** Bytes the store already held, so weren't stored again. */
  deduplicatedBytes: number;
}

/** Result of a `commit`: the revision it produced, plus what it stored. */
export interface LoreCommitResult {
  revision: LoreRevision;
  stats?: LoreCommitStats;
}

/** A single file's diff. */
export interface LoreFileDiff {
  path: string;
  /** Original path, when the file was moved. */
  from?: string;
  change: LoreChangeType;
  /** Unified-diff body (the `@@ … @@` hunks and context/changed lines). */
  hunks: string;
  /** True when the file is binary (no textual diff). */
  binary?: boolean;
}

/** Whitespace handling for diffs. */
export interface LoreDiffOptions {
  /** Treat runs of whitespace, and trailing whitespace, as equal. */
  ignoreWhitespace?: boolean;
}

/** A revision plus its changed files (from `revision info --delta`). */
export interface LoreRevisionDetail {
  revision: LoreRevision;
  files: LoreFileChange[];
}

/** A link (sub-repo mount) from `link list`. */
export interface LoreLink {
  /** ID of the linked repository. */
  id: string;
  /** Mount path in this repo. */
  linkPath: string;
  /** Path inside the linked repo. */
  sourcePath: string;
  /** Branch of the linked repo it's pinned to. */
  branch?: string;
  /** True when the link follows the branch, rather than one revision. */
  tracking?: boolean;
  revision?: string;
}

/** A layer (overlay) from `layer list`. */
export interface LoreLayer {
  /** ID of the overlaid repository. */
  repository: string;
  revision: string;
  /** Where the layer is placed in this repo. */
  targetPath: string;
  /** Path inside the overlaid repository ("/" for all of it). */
  sourcePath: string;
  /** Metadata key used to match revisions, if any. */
  metadata?: string;
}

/** A repository on a Lore server, from `repository list <server-url>`. */
export interface LoreRemoteRepo {
  name: string;
  /** Stable 32-hex repository id (does not change when the repo is renamed). */
  id: string;
}

export interface LoreBranchRef {
  name: string;
  /** Branch ID. */
  id: string;
  /** True for the current branch. */
  current: boolean;
}

export interface LoreBranches {
  /** Branches in this working copy. */
  local: LoreBranchRef[];
  /** Branches that are only on the server. */
  remoteOnly: LoreBranchRef[];
}

export interface LorePushResult {
  /** The branch that was pushed. */
  branch: string;
  /** Number of revisions pushed; 0 when the remote already had everything. */
  revisions: number;
  /** The remote's head after the push. */
  head?: LoreRevisionRef;
  /** Bytes sent to the server. */
  bytes: number;
}

export interface LoreSyncResult {
  /** True when already up to date (no revision pulled). */
  upToDate: boolean;
  branch: string;
  /** Revision the working copy ended up on. */
  toRevision?: LoreRevisionRef;
  /** True when the sync merged the remote's revisions with local ones. */
  merged: boolean;
  /** True when that merge stopped on conflicts. */
  hasConflicts: boolean;
}

/** Result of a branch create/switch. */
export interface LoreBranchOpResult {
  branch: string;
  signature?: string;
}

/** A file lock (Perforce-style exclusive checkout). */
export interface LoreLock {
  /** Locked path, relative to the repo root. */
  path: string;
  /** Who holds it, or '<unknown>' when the server has no identities (auth disabled). */
  owner: string;
  /** Whether the logged-in user holds it. Undefined when that can't be told. */
  mine?: boolean;
  /** ID of the branch the lock is held on. */
  branch?: string;
  /** When it was locked, in milliseconds since the epoch. */
  lockedAt?: number;
}

/** A node in the repository tree (from `repository dump`). */
export interface LoreTreeNode {
  /** Full path relative to repo root (e.g. "src/util.txt"). Dirs keep a trailing slash off. */
  path: string;
  /** Basename. */
  name: string;
  isDir: boolean;
  /** Size in bytes (directories report their subtree size). */
  size: number;
}

/** File metadata (from `file info`). */
export interface LoreFileInfo {
  path: string;
  type: string;
  size: number;
  hash?: string;
  /** Status char: '-' clean, 'M', 'A', 'D' or '!' for a conflict. */
  status?: string;
}

/** One entry in a file's history (from `file history`): how it changed at a revision. */
export interface LoreFileHistoryEntry {
  /** The file's path at this revision (it differs from today's before a move). */
  path: string;
  /** Change code for this revision (A/M/D/R/C). */
  change: string;
  number: number;
  signature: string;
  time: number;
  date: string;
  author: string;
  message: string;
}

/** A run of lines last changed by one revision (from `file audit`). */
export interface LoreBlameRange {
  /** First and last line, 1-based and inclusive. */
  first: number;
  last: number;
  /** Signature of the revision, or null when the lines have none. */
  revision: string | null;
  /** 'attributed', 'uncommitted' (a local edit), or why Lore couldn't tell. */
  outcome: string;
}

/** Whether a file can be merged, and what decided it (from `file unmergeable show`). */
export interface LoreUnmergeable {
  path: string;
  unmergeable: boolean;
  /** The file's own setting, the repository's extension list, or nothing. */
  source: 'file' | 'extensionList' | 'neither';
}

/** A registered working copy of a repository on this machine. */
export interface LoreInstance {
  path: string;
  branch: string;
  revision: string;
  /** True when its folder no longer exists. */
  stale: boolean;
}

/** Something that happened in the repository (from `notification subscribe`). */
export interface LoreNotification {
  /** The event, e.g. 'notificationBranchPushed'. */
  type: string;
  /** When ugit received it, in milliseconds since the epoch. */
  time: number;
  /** User ID, or undefined when the server has no identities. */
  user?: string;
  /** Branch ID. */
  branch?: string;
  revisionNumber?: number;
  paths?: string[];
}

/**
 * One step of an in-progress `revision bisect`. Bisect is a *stateless* step command: each call
 * syncs the working tree to the midpoint between `start` (last known good) and `end` (first known
 * bad), then prints the two ranges to use next depending on whether the midpoint contains the
 * change. The GUI re-invokes with the chosen range until the search narrows to one revision.
 */
export interface LoreBisectStep {
  /** Revision the working tree was synced to for this step (the one to test). */
  midpoint?: LoreRevisionRef;
  /** Range to bisect next if the midpoint DOES contain the change (start exclusive, end inclusive). */
  ifContains?: { start: string; end: string };
  /** Range to bisect next if the midpoint does NOT contain the change. */
  ifClean?: { start: string; end: string };
  /** True once the search has narrowed to a single revision (`culprit` is the answer). */
  complete: boolean;
  /** The identified revision (e.g. "@2") when complete. */
  culprit?: string;
}

/** One key/value metadata entry on a branch or revision (from `… metadata get`). */
export interface LoreMetadataEntry {
  key: string;
  value: string;
}

/** Result of `branch diff`: the changes in `source` that aren't in `target`. */
export interface LoreBranchDiff {
  sourceBranch: string;
  targetBranch: string;
  /** Latest revision signatures of each branch. */
  sourceRevision?: string;
  targetRevision?: string;
  /** The common ancestor: what the source branch's changes are relative to. */
  baseRevision?: string;
  files: LoreFileChange[];
}

/** One configured shared store (from `shared-store info`). */
export interface LoreSharedStore {
  /** Remote URL the store backs (e.g. "127.0.0.1:41337"). */
  remoteUrl: string;
  /** On-disk path of the store. */
  path: string;
  /** Whether the store directory currently exists. */
  exists: boolean;
}

/** Parsed `shared-store info`: the global auto-use flag plus the configured stores. */
export interface LoreSharedStoreInfo {
  /** True when clones use the shared store automatically without `--use-shared-store`. */
  useAutomatically: boolean;
  stores: LoreSharedStore[];
}

// The conflict marker format isn't Lore-specific, so the parser and its types are
// shared with the Git side.
export type { ConflictChoice, ConflictSegment } from '../utils/conflictMarkers';
