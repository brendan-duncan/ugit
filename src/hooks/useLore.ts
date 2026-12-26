import { useState, useEffect, useRef, useCallback } from 'react';
import {
  LoreClient, resolveLoreBin, setLoreBinOverride, runLore, isLoreVersionTooOld, LoreStatus, LoreBranches, LoreBranchRef, LoreLock, LoreRevision,
  LoreLink, LoreLayer, LoreTreeNode, LoreStashStore, LoreStash, LoreNotification,
} from '../lore';
import { RunningCommand } from '../components/types';
import { useSettings } from '../contexts/SettingsContext';

/** Length of one notification subscription. It bounds how long a stray process can outlive ugit. */
const SUBSCRIBE_SECONDS = 300;
/** Delay before subscribing again after a failure, doubling up to the maximum. */
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 120_000;
/**
 * Window event sent around installing Lore, with `detail.installing`. No subscription runs in
 * between, because Windows can't replace an executable that's running.
 */
export const LORE_INSTALL_EVENT = 'ugit-lore-install';
/** Notifications kept for the activity list. */
const MAX_ACTIVITY = 200;

interface UseLoreOptions {
  repoPath: string;
  /** Only the active tab listens for repository events. */
  isActive: boolean;
  onError?: (error: Error) => void;
}

interface UseLoreResult {
  client: LoreClient | null;
  status: LoreStatus | null;
  history: LoreRevision[];
  branches: LoreBranches | null;
  /** Current locks, or null when the server couldn't be asked. */
  locks: LoreLock[] | null;
  links: LoreLink[];
  layers: LoreLayer[];
  /** Revisions unioned across all local branches, for the revision graph. */
  graph: LoreRevision[];
  /** The repository tree (sparse view), for the file browser. */
  tree: LoreTreeNode[];
  /** Client-side stash store (emulated; null until the client is ready). */
  stashStore: LoreStashStore | null;
  stashes: LoreStash[];
  /** Active sparse view filter (.lore/view), or null for a full checkout. */
  view: string | null;
  /** Repository events seen while the tab was active, newest first. */
  activity: LoreNotification[];
  /** True while the server is sending repository events. */
  live: boolean;
  /** The installed CLI's version, when it's too old for ugit; otherwise null. */
  outdatedVersion: string | null;
  isLoading: boolean;
  error: string | null;
  commandState: RunningCommand[];
  /**
   * Reload everything. `scan` (default true) runs `status --scan` (a filesystem walk that
   * persists dirty flags) to pick up working-tree edits; pass `{ scan: false }` after operations
   * that can't change the working tree (lock, push, metadata, …) to skip that walk.
   */
  refresh: (opts?: { scan?: boolean }) => Promise<void>;
}

/** Local branches, plus the server's branches that aren't here. */
function mergeBranches(local: LoreBranchRef[], remote: LoreBranchRef[]): LoreBranches {
  const ids = new Set(local.map(b => b.id));
  return { local, remoteOnly: remote.filter(b => !ids.has(b.id)) };
}

/**
 * Lore counterpart to useGitAdapter + useRepositoryData: creates a LoreClient for the repo, wires
 * the command-state callback for the busy UI, loads the repository, and keeps the parts other
 * people change (remote revision, branches, locks) current through Lore's notifications.
 */
export function useLore({ repoPath, isActive, onError }: UseLoreOptions): UseLoreResult {
  const { settings } = useSettings();
  /** Configured path to `lore`; undefined until the settings are loaded. */
  const loreBinPath = settings?.loreBinPath ?? (settings ? '' : undefined);
  const [client, setClient] = useState<LoreClient | null>(null);
  const [status, setStatus] = useState<LoreStatus | null>(null);
  const [history, setHistory] = useState<LoreRevision[]>([]);
  const [branches, setBranches] = useState<LoreBranches | null>(null);
  const [locks, setLocks] = useState<LoreLock[] | null>(null);
  const [links, setLinks] = useState<LoreLink[]>([]);
  const [layers, setLayers] = useState<LoreLayer[]>([]);
  const [graph, setGraph] = useState<LoreRevision[]>([]);
  const [tree, setTree] = useState<LoreTreeNode[]>([]);
  const [stashStore, setStashStore] = useState<LoreStashStore | null>(null);
  const [stashes, setStashes] = useState<LoreStash[]>([]);
  const [view, setView] = useState<string | null>(null);
  const [activity, setActivity] = useState<LoreNotification[]>([]);
  const [live, setLive] = useState<boolean>(false);
  const [outdatedVersion, setOutdatedVersion] = useState<string | null>(null);
  const [installing, setInstalling] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [commandState, setCommandState] = useState<RunningCommand[]>([]);
  const clientRef = useRef<LoreClient | null>(null);
  const stashStoreRef = useRef<LoreStashStore | null>(null);
  /** Bumped by each full load, so results that a newer load has overtaken are dropped. */
  const loadSeq = useRef(0);

  // Keep the latest onError in a ref so `load`/`refresh` can stay stable identities. Passing
  // an inline `onError` (new function each render) must NOT churn the load callback, or the
  // mount effect would re-fire every render and spin in an infinite reload loop.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Create the client once per repo path and Lore executable.
  useEffect(() => {
    if (loreBinPath === undefined) return;
    setLoreBinOverride(loreBinPath);
    const c = new LoreClient(repoPath, {
      bin: resolveLoreBin(),
      commandStateCallback: (isStarting, id, command, time) => {
        setCommandState(prev =>
          isStarting ? [...prev, { id, command, time }] : prev.filter(cmd => cmd.id !== id),
        );
      },
    });
    clientRef.current = c;
    const store = new LoreStashStore(c);
    stashStoreRef.current = store;
    setStashStore(store);
    setClient(c);
    setActivity([]);
    return () => {
      c.commandStateCallback = null;
      clientRef.current = null;
    };
  }, [repoPath, loreBinPath]);

  // Stable across renders (no reactive deps) so effects keyed on it don't loop.
  const load = useCallback(async (opts?: { scan?: boolean }) => {
    const c = clientRef.current;
    if (!c) return;
    const seq = ++loadSeq.current;
    const current = () => seq === loadSeq.current && clientRef.current === c;
    try {
      setIsLoading(true);
      setError(null);
      // Lore may have been installed or updated since the last load.
      c.bin = resolveLoreBin();
      const version = await runLore({ bin: c.bin, cwd: repoPath, argv: ['--version'] });
      if (current()) setOutdatedVersion(isLoreVersionTooOld(version.stdout) ? version.stdout.trim() : null);

      // Revisions refer to branches by ID, so the names have to be known first.
      const local = await c.localBranches();
      const [st, hist, remote, lks, lnk, lyr, gr, tr, vw] = await Promise.all([
        c.status({ scan: opts?.scan !== false }),
        c.history(),
        // These ask the server; the working copy is still usable when it's unreachable.
        c.remoteBranches().catch(() => []),
        c.locks().catch(() => null),
        c.links(),
        c.layers(),
        c.graphRevisions(local.map(b => b.name)),
        c.tree(undefined, 1), // top level only; the tree view lazily loads deeper levels
        c.readView(),
      ]);
      if (!current()) return;
      setStatus(st);
      setHistory(hist);
      setBranches(mergeBranches(local, remote));
      setLocks(lks);
      setLinks(lnk);
      setLayers(lyr);
      setGraph(gr);
      setTree(tr);
      setView(vw);
      if (stashStoreRef.current) setStashes(stashStoreRef.current.list());
    } catch (err) {
      if (!current()) return;
      const message = err instanceof Error ? err.message : 'Failed to load Lore repository';
      setError(message);
      onErrorRef.current?.(new Error(message));
    } finally {
      if (seq === loadSeq.current) setIsLoading(false);
    }
  }, [repoPath]);

  // Initial load once the client exists (fires only when `client` changes, not every render).
  useEffect(() => {
    if (client) load();
  }, [client, load]);

  // Reload only what other people's work changes: no filesystem walk and no busy indicator.
  const loadRemoteState = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    const seq = loadSeq.current;
    try {
      const [st, local, remote, lks] = await Promise.all([
        c.status({ skipNotification: true }),
        c.localBranches(),
        c.remoteBranches(),
        c.locks(),
      ]);
      if (seq !== loadSeq.current || clientRef.current !== c) return; // a full load overtook this
      setStatus(prev => (prev ? st : prev)); // the first load sets everything together
      setBranches(mergeBranches(local, remote));
      setLocks(lks);
    } catch { /* the next event or refresh tries again */ }
  }, []);

  // Pause the subscription while Lore is being installed, and pick up the new version after.
  useEffect(() => {
    const onInstall = (e: Event) => {
      const now = !!(e as CustomEvent).detail?.installing;
      setInstalling(now);
      if (!now) load({ scan: false });
    };
    window.addEventListener(LORE_INSTALL_EVENT, onInstall);
    return () => window.removeEventListener(LORE_INSTALL_EVENT, onInstall);
  }, [load]);

  // Listen for repository events while this tab is active.
  useEffect(() => {
    if (!client || !isActive || installing) return;
    const abort = new AbortController();
    let reload: ReturnType<typeof setTimeout> | undefined;
    // A push arrives as a burst of events; reload once for all of them.
    const reloadSoon = () => {
      clearTimeout(reload);
      reload = setTimeout(() => { if (!abort.signal.aborted) loadRemoteState(); }, 500);
    };

    (async () => {
      let retry = RETRY_MIN_MS;
      while (!abort.signal.aborted) {
        const started = Date.now();
        let failed = false;
        try {
          await client.subscribe(
            SUBSCRIBE_SECONDS,
            (event) => { setActivity(prev => [event, ...prev].slice(0, MAX_ACTIVITY)); reloadSoon(); },
            abort.signal,
            // Catch up on what happened before the subscription started.
            () => { setLive(true); reloadSoon(); },
          );
        } catch {
          failed = true;
        }
        if (abort.signal.aborted) break;
        if (failed || Date.now() - started < RETRY_MIN_MS) {
          setLive(false);
          const wait = retry;
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, wait);
            abort.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          retry = Math.min(retry * 2, RETRY_MAX_MS);
        } else {
          retry = RETRY_MIN_MS;
        }
      }
    })();

    const stop = () => abort.abort();
    window.addEventListener('beforeunload', stop);
    return () => {
      window.removeEventListener('beforeunload', stop);
      clearTimeout(reload);
      stop();
      setLive(false);
    };
  }, [client, isActive, installing, loadRemoteState]);

  return {
    client, status, history, branches, locks, links, layers, graph, tree, stashStore, stashes, view,
    activity, live, outdatedVersion, isLoading, error, commandState, refresh: load,
  };
}
