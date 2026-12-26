import fs from 'fs';
import path from 'path';
import { LoreClient } from './LoreClient';

// Client-side stash emulation for Lore (which has no native stash). Stashes live in
// .lore/stashes/<id>/ — local-only (never pushed) and invisible to Lore's VCS operations.
// Each stash is a manifest.json plus a blobs/ folder holding the captured file bytes.

const STASH_DIR = '.lore/stashes';

export interface LoreStashFile {
  /** Repo-relative path. */
  path: string;
  /** Change code at capture time: 'A' (added/untracked), 'M' (modified), 'D' (deleted), 'R' (moved). */
  change: string;
  /** Where a moved file came from. */
  from?: string;
  /** True if the file was staged when stashed. */
  staged: boolean;
  /** Blob filename under blobs/ holding the captured bytes (absent for deletions). */
  blob?: string;
}

export interface LoreStash {
  id: string;
  /** Short description. */
  message: string;
  /** Long/extended description. */
  description: string;
  /** Branch the stash was created on. */
  branch: string;
  /** ISO timestamp. */
  date: string;
  files: LoreStashFile[];
}

/** A change to stash. */
export interface StashInput { path: string; change: string; staged: boolean; from?: string; }

export class LoreStashStore {
  constructor(private client: LoreClient) {}

  private base(): string { return path.join(this.client.repoPath, STASH_DIR); }
  private stashDir(id: string): string { return path.join(this.base(), id); }

  /** List stashes, newest first. */
  list(): LoreStash[] {
    try {
      const base = this.base();
      if (!fs.existsSync(base)) return [];
      return fs.readdirSync(base)
        .map(id => { try { return JSON.parse(fs.readFileSync(path.join(base, id, 'manifest.json'), 'utf8')) as LoreStash; } catch { return null; } })
        .filter((s): s is LoreStash => s != null)
        .sort((a, b) => b.date.localeCompare(a.date));
    } catch {
      return [];
    }
  }

  /**
   * Capture the given changes into a new stash. When `keep` is false (the default git behavior),
   * the changes are then removed from the working tree (revert modified/deleted, delete added).
   */
  async create(opts: { message: string; description: string; branch: string; files: StashInput[]; keep: boolean }): Promise<void> {
    if (opts.files.length === 0) return;
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const sdir = this.stashDir(id);
    const blobs = path.join(sdir, 'blobs');
    fs.mkdirSync(blobs, { recursive: true });

    let manifestFiles: LoreStashFile[];
    try {
      manifestFiles = opts.files.map((f, i) => {
        const entry: LoreStashFile = { path: f.path, change: f.change, staged: f.staged, from: f.from };
        if (f.change !== 'D') {
          // Captured before anything is rolled back, so a file that can't be read stops the stash
          // here rather than losing its changes below.
          entry.blob = String(i);
          fs.copyFileSync(path.join(this.client.repoPath, f.path), path.join(blobs, entry.blob));
        }
        return entry;
      });
    } catch (err) {
      fs.rmSync(sdir, { recursive: true, force: true });
      throw err;
    }

    const stash: LoreStash = {
      id, message: opts.message, description: opts.description, branch: opts.branch,
      date: new Date().toISOString(), files: manifestFiles,
    };
    fs.writeFileSync(path.join(sdir, 'manifest.json'), JSON.stringify(stash, null, 2));

    if (!opts.keep) {
      const staged = opts.files.filter(f => f.staged).map(f => f.path);
      if (staged.length) await this.client.unstage(staged);
      // Resetting a moved file moves it back.
      const tracked = opts.files.filter(f => f.change !== 'A' && f.change !== 'C').map(f => f.path);
      if (tracked.length) await this.client.discard(tracked);
      opts.files.filter(f => f.change === 'A' || f.change === 'C').forEach(f => this.client.deleteWorkingFile(f.path));
    }
  }

  /** Restore a stash into the working tree. `pop` deletes the stash after applying. */
  async apply(id: string, pop: boolean): Promise<void> {
    const sdir = this.stashDir(id);
    const manifest = JSON.parse(fs.readFileSync(path.join(sdir, 'manifest.json'), 'utf8')) as LoreStash;
    const restage: string[] = [];
    const moves: Array<[string, string]> = [];
    for (const f of manifest.files) {
      const target = path.join(this.client.repoPath, f.path);
      if (f.change === 'D') {
        fs.rmSync(target, { force: true }); // re-apply the deletion
      } else if (f.blob) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(sdir, 'blobs', f.blob), target);
        if (f.change === 'R' && f.from) {
          fs.rmSync(path.join(this.client.repoPath, f.from), { force: true });
          moves.push([f.from, f.path]);
        }
      }
      if (f.staged) restage.push(f.path);
    }
    // Recording a move stages it, so one that wasn't staged is unstaged again.
    for (const [from, to] of moves) {
      await this.client.stageMove(from, to);
      if (!restage.includes(to)) await this.client.unstage([to]);
    }
    if (restage.length) await this.client.stage(restage);
    if (pop) this.remove(id);
  }

  /** Update a stash's short/long description. */
  rename(id: string, message: string, description: string): void {
    const file = path.join(this.stashDir(id), 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8')) as LoreStash;
    manifest.message = message;
    manifest.description = description;
    fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  }

  /** Read a stashed file's captured bytes (for viewing stash contents). Null if missing. */
  readBlobBytes(id: string, blob: string): Buffer | null {
    try { return fs.readFileSync(path.join(this.stashDir(id), 'blobs', blob)); } catch { return null; }
  }

  /** Delete a stash. */
  remove(id: string): void {
    fs.rmSync(this.stashDir(id), { recursive: true, force: true });
  }
}
