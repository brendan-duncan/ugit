import { execFile, spawn } from 'child_process';

/** Result of running the lore CLI once. */
export interface LoreProcessResult {
  stdout: string;
  stderr: string;
  /** Process exit code (0 = success). */
  exitCode: number;
}

/** One line of `--json` output: `{"tagName": "...", "data": {...}}`. */
export interface LoreEvent {
  tagName: string;
  data: any;
}

/** The oldest lore CLI whose `--json` output and options ugit relies on. */
export const LORE_MIN_VERSION = '0.16.0';

/** Lore's own error codes (LoreErrorCode) that ugit handles specially. */
export const LoreErrorCode = {
  InvalidArguments: 3,
  NotSupported: 9,
  NotAuthenticated: 16,
  NotAuthorized: 17,
  TokenNotFound: 18,
  Disconnected: 28,
  NotConnected: 29,
  NothingStaged: 40,
  BranchAdvanced: 41,
  Divergent: 42,
  LocalModifications: 44,
  LockNotOwned: 45,
} as const;

/** What to do about an error, where the CLI's own message doesn't say. */
const ERROR_HINTS: Record<number, string> = {
  [LoreErrorCode.NotAuthenticated]: 'Log in to the server from the repository menu (Log In to Server…).',
  [LoreErrorCode.TokenNotFound]: 'Log in to the server from the repository menu (Log In to Server…).',
  [LoreErrorCode.NotAuthorized]: 'Your account doesn\'t have access to this repository on the server.',
  [LoreErrorCode.Disconnected]: 'Check that the Lore server is running and reachable.',
  [LoreErrorCode.NotConnected]: 'Check that the Lore server is running and reachable.',
  [LoreErrorCode.LocalModifications]: 'Commit, stash or discard the local changes first.',
};

/** Parse one line of `--json` output; null for anything that isn't an event. */
export function parseLoreEvent(line: string): LoreEvent | null {
  const text = line.trim();
  if (!text.startsWith('{')) return null;
  try {
    const event = JSON.parse(text);
    return event && typeof event.tagName === 'string' ? { tagName: event.tagName, data: event.data ?? {} } : null;
  } catch {
    return null;
  }
}

/** Parse `--json` output into its events, in order. */
export function parseLoreEvents(text: string): LoreEvent[] {
  const events: LoreEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    const event = parseLoreEvent(line);
    if (event) events.push(event);
  }
  return events;
}

/** Drop the source locations ("  at lore-revision\src\…") that Lore appends to its messages. */
function stripTrace(text: string): string {
  return text
    .split(/\r?\n/)
    .filter(line => !/^\s+at .*\.rs:\d+/.test(line))
    .join('\n')
    .trim();
}

/** Work out a readable message (and Lore's error code) from a failed command's output. */
function describeFailure(argv: string[], exitCode: number, stdout: string, stderr: string): { message: string; code: number } {
  // Bad arguments are reported by the argument parser, as plain text even with --json.
  if (/unexpected argument|unrecognized subcommand|invalid value/.test(stderr)) {
    const first = stderr.split(/\r?\n/)[0].replace(/^error:\s*/, '');
    return {
      message: `${first}\n\nugit needs Lore ${LORE_MIN_VERSION} or newer. Update it in Settings → Lore.`,
      code: exitCode,
    };
  }

  const events = parseLoreEvents(stdout);
  const error = events.find(e => e.tagName === 'complete')?.data?.error;
  if (!error?.message) {
    return { message: stripTrace(stderr) || (events.length ? '' : stripTrace(stdout)) || `lore ${argv[0]} exited with code ${exitCode}`, code: exitCode };
  }

  // The log explains the failure in more detail (e.g. which file is in the way). The relay
  // entry only repeats the error itself.
  const details = events
    .filter(e => e.tagName === 'log' && e.data.level === 'error' && !/::relay$/.test(e.data.location ?? ''))
    .map(e => stripTrace(String(e.data.message ?? '')))
    .filter(m => m && m !== error.message);
  const code = error.errorCode ?? exitCode;
  const parts = [stripTrace(error.message), [...new Set(details)].slice(0, 10).join('\n'), ERROR_HINTS[code] ?? ''];
  return { message: parts.filter(Boolean).join('\n\n'), code };
}

/** Thrown when the lore CLI exits non-zero. Carries captured output for diagnostics. */
export class LoreCommandError extends Error {
  /** Lore's own error code (see LoreErrorCode), or the exit code when it gave none. */
  public readonly code: number;

  constructor(
    public readonly argv: string[],
    public readonly exitCode: number,
    public readonly stdout: string,
    public readonly stderr: string,
  ) {
    const { message, code } = describeFailure(argv, exitCode, stdout, stderr);
    super(message);
    this.name = 'LoreCommandError';
    this.code = code;
  }
}

/**
 * Global flags we ALWAYS pass:
 *  --non-interactive : never block on a prompt (per-link commit messages, etc.)
 *  -P / --no-pager   : never invoke a pager (would hang a spawned process)
 * They go first, so that a command can end with `--` and free-form text (a commit message that
 * starts with a dash, for example).
 */
const ALWAYS_ARGS = ['--non-interactive', '-P'];

const DEFAULT_MAX_BUFFER = 1024 * 1024 * 256; // 256 MiB — diffs/history can be large.

export interface RunLoreParams {
  /** Absolute path to the lore executable. */
  bin: string;
  /**
   * Working directory for the process. MUST be the repository root: lore resolves file-path
   * arguments (stage/diff/status <path>) relative to CWD, NOT to --repository. A wrong CWD
   * makes stage silently no-op with "Ignoring invalid path".
   */
  cwd: string;
  /** The subcommand and its arguments, e.g. ['status', '--scan'] or ['stage', 'a.txt']. */
  argv: string[];
  /** Ask for `--json` output (default false). */
  json?: boolean;
  /** Throw LoreCommandError on non-zero exit (default true). */
  throwOnError?: boolean;
  maxBuffer?: number;
}

function fullArgs(params: RunLoreParams): string[] {
  return [...ALWAYS_ARGS, ...(params.json ? ['--json'] : []), ...params.argv];
}

/** Turn a failure to launch the CLI at all into something actionable. */
function launchError(bin: string, err: NodeJS.ErrnoException): Error {
  if (err.code === 'ENOENT')
    return new Error(`Could not run the Lore CLI ("${bin}"). Install it, or set its path, in Settings → Lore.`);
  return err;
}

/**
 * Run the lore CLI once in `cwd`, returning captured output. Pure I/O — no command-state
 * notification (LoreClient layers that on top).
 */
export function runLore(params: RunLoreParams): Promise<LoreProcessResult> {
  const { bin, cwd, argv, throwOnError = true, maxBuffer = DEFAULT_MAX_BUFFER } = params;
  return new Promise((resolve, reject) => {
    execFile(bin, fullArgs(params), { cwd, maxBuffer, windowsHide: true }, (error, stdout, stderr) => {
      const code = (error as any)?.code;
      // A string code means the process never ran (ENOENT) or was cut off (output too large).
      if (error && typeof code === 'string') { reject(launchError(bin, error as NodeJS.ErrnoException)); return; }
      const exitCode = error ? (typeof code === 'number' ? code : 1) : 0;
      const result: LoreProcessResult = { stdout: stdout ?? '', stderr: stderr ?? '', exitCode };
      if (error && throwOnError) {
        reject(new LoreCommandError(argv, exitCode, result.stdout, result.stderr));
      } else {
        resolve(result);
      }
    });
  });
}

/** Run the lore CLI with `--json` and return its events. */
export async function runLoreJson(params: Omit<RunLoreParams, 'json'>): Promise<LoreEvent[]> {
  return parseLoreEvents((await runLore({ ...params, json: true })).stdout);
}

export interface RunLoreStreamingParams extends RunLoreParams {
  /** Called with each line emitted on stdout/stderr as it arrives (progress reporting). */
  onLine?: (line: string) => void;
  /** Aborting this stops the process; the call then resolves with what was captured. */
  signal?: AbortSignal;
}

/**
 * Run the lore CLI streaming its output line-by-line via `onLine` (for long operations like
 * clone, where the user wants live progress). Resolves with the full captured output.
 */
export function runLoreStreaming(params: RunLoreStreamingParams): Promise<LoreProcessResult> {
  const { bin, cwd, argv, throwOnError = true, onLine, signal } = params;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { resolve({ stdout: '', stderr: '', exitCode: 0 }); return; }
    const child = spawn(bin, fullArgs(params), { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const text = { out: '', err: '' };
    const partial = { out: '', err: '' };

    const pump = (chunk: string, which: 'out' | 'err') => {
      text[which] += chunk;
      const lines = (partial[which] + chunk).split(/\r?\n/);
      partial[which] = lines.pop() ?? ''; // keep the trailing partial line
      if (onLine) for (const line of lines) if (line.trim()) onLine(line);
    };

    // setEncoding keeps multi-byte characters intact when they straddle two chunks.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => pump(d, 'out'));
    child.stderr.on('data', d => pump(d, 'err'));

    const stop = () => { child.kill(); };
    signal?.addEventListener('abort', stop, { once: true });

    child.on('error', err => { signal?.removeEventListener('abort', stop); reject(launchError(bin, err)); });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', stop);
      // flush any trailing partial lines
      if (onLine) {
        if (partial.out.trim()) onLine(partial.out);
        if (partial.err.trim()) onLine(partial.err);
      }
      const exitCode = code ?? (signal?.aborted ? 0 : 1);
      const result: LoreProcessResult = { stdout: text.out, stderr: text.err, exitCode };
      if (exitCode !== 0 && throwOnError && !signal?.aborted) {
        reject(new LoreCommandError(argv, exitCode, text.out, text.err));
      } else {
        resolve(result);
      }
    });
  });
}

/** Does this error mean the user has to log in to the server? */
export function isLoreAuthError(err: unknown): boolean {
  return err instanceof LoreCommandError
    && (err.code === LoreErrorCode.NotAuthenticated || err.code === LoreErrorCode.TokenNotFound);
}

/** Pull `major.minor.patch` out of `lore --version` output (e.g. "lore 0.16.0+412"). */
function versionParts(text: string): number[] | null {
  const m = text.match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Is this `--version` output older than the version ugit needs? False when it can't be read. */
export function isLoreVersionTooOld(version: string | null | undefined): boolean {
  const have = version ? versionParts(version) : null;
  if (!have) return false;
  const need = versionParts(LORE_MIN_VERSION)!;
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] < need[i];
  return false;
}
