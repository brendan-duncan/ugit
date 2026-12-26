import fs from 'fs';
import os from 'os';
import path from 'path';

// User-configured path (from Settings → Lore), mirrored here so the sync resolver can use it.
let configuredBin: string | null = null;

/** Set (or clear) the user-configured `lore` binary path. Called when settings load/change. */
export function setLoreBinOverride(binPath: string | null | undefined): void {
  configuredBin = binPath && binPath.trim() ? binPath.trim() : null;
}

/** Where the install scripts put the binaries: ~/bin on Windows, ~/.local/bin elsewhere. */
const INSTALL_DIRS = [path.join(os.homedir(), 'bin'), path.join(os.homedir(), '.local', 'bin')];

function findInstalled(name: string): string | null {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  return INSTALL_DIRS.map(dir => path.join(dir, exe)).find(file => fs.existsSync(file)) ?? null;
}

/**
 * Resolve the path to the `lore` executable. Order:
 *   1. The path configured in Settings → Lore (if set and it exists).
 *   2. LORE_BIN environment variable (explicit override).
 *   3. Where the install script puts it.
 *   4. bare 'lore' — relies on PATH (execFile will resolve it).
 */
export function resolveLoreBin(): string {
  if (configuredBin && fs.existsSync(configuredBin)) return configuredBin;

  const envBin = process.env.LORE_BIN;
  if (envBin && fs.existsSync(envBin)) return envBin;

  return findInstalled('lore') ?? 'lore';
}

// User-configured `loreserver` path (from Settings → Lore), mirrored for the sync resolver.
let configuredServerBin: string | null = null;

/** Set (or clear) the user-configured `loreserver` binary path. */
export function setLoreServerOverride(binPath: string | null | undefined): void {
  configuredServerBin = binPath && binPath.trim() ? binPath.trim() : null;
}

/**
 * Resolve the path to the `loreserver` executable. Order: Settings path → LORE_SERVER_BIN env →
 * where the install script puts it → bare 'loreserver' (PATH).
 */
export function resolveLoreServerBin(): string {
  if (configuredServerBin && fs.existsSync(configuredServerBin)) return configuredServerBin;

  const envBin = process.env.LORE_SERVER_BIN;
  if (envBin && fs.existsSync(envBin)) return envBin;

  return findInstalled('loreserver') ?? 'loreserver';
}
