# Using Lore in ugit

A practical guide to working with [Lore](https://epicgames.github.io/lore/) repositories in
ugit — from putting an existing game project under version control, through day-to-day work, to
a team collaborating on it. Lore is a **centralized, Perforce-style** VCS built for large game
projects: a server is the source of truth, big binary assets are first-class, and files can be
**exclusively locked** while you edit them.

ugit shows a Lore repository in its own **Lore panel** (a tab tinted violet). The panel is
GUI-first; the one place you still touch the command line is running/standing up the **Lore
server**, covered below.

> Status: experimental. ugit needs **Lore 0.16.0 or newer**. Everything here works against a local
> dev server. Logging in is not verified against a secured server (the dev server runs with auth
> disabled).

---

## 1. How the pieces fit

- **Lore server** — the source of truth. Holds every revision and the canonical branch
  pointers; arbitrates pushes and locks. A team runs one shared server; you run a local one for
  development. Repositories are addressed by URL: `lore://host:port/name`.
- **Working copy** — a local checkout on your machine (a folder with a `.lore/` directory).
  It can be a **sparse** subset of a huge repo; assets are fetched lazily.
- **ugit Lore panel** — the GUI you work in: stage/commit, branches, merge, locks, the
  repository tree, per-asset history, sync/push.

The mental model is Perforce, not git: you're always working against a central server, and for
unmergeable binary assets you **lock before you edit** so two people can't clobber each other.

---

## 2. Installing Lore and running a server

### Install the Lore tools

ugit drives the `lore` CLI (and, for a local server, `loreserver`). Get them either way:

- **From ugit:** **Settings → Lore**. Click **Install Lore** (or **Update Lore**, if the installed
  version is too old) — ugit runs Epic's official installer for your platform, once for `lore` and
  once for `loreserver`, and re-detects the binaries. Stop a local server first.
- **By hand** (Epic's [install script](https://epicgames.github.io/lore/how-to/install-lore-cli/)):
  - macOS/Linux: `curl -fsSL https://raw.githubusercontent.com/EpicGames/lore/main/scripts/install.sh | bash`
  - Windows (PowerShell): `irm https://raw.githubusercontent.com/EpicGames/lore/main/scripts/install.ps1 | iex`

  The installer downloads `lore` and adds it to your PATH. Run it again with the environment
  variable `LORE_SERVER=1` to get `loreserver`. Verify with `lore --version`.

**Upgrading from an older Lore?** Copy the server's data folder before you start the new server.
It updates the store, and an older server may not be able to read it afterwards.

**Where ugit looks for the binaries:** the **Lore Executable Path** / **Lore Server Path** in
Settings first, then the `LORE_BIN` / `LORE_SERVER_BIN` environment variables, then the installer's
folder (`~/bin` on Windows, `~/.local/bin` elsewhere), then `PATH`. Set the Settings path if your install lives somewhere non-standard.

### Run a local server

You need a server before you can create or clone a repo. For a real team this is shared,
durable, authenticated infrastructure; for trying things out you run a local one.

- **From ugit:** **File → Local Lore Server…** — pick a **data folder** (where the store lives) and
  click **Start**. ugit launches `loreserver` against that folder, shows a live **health status**,
  and offers **Stop**. The repo URL is `lore://127.0.0.1:41337/`. Use **Stop** rather than ending
  the process: a push takes a few seconds to reach the disk, and on Windows ugit waits for that
  before it ends the server.
- **By CLI:** the demo install starts one for you (re-run the install script with the demo flag —
  `LORE_DEMO=1` on Windows, `--demo` on macOS/Linux), or run `loreserver` directly.

Either way the server listens on **41337** (QUIC + gRPC) and **41339** (HTTP). Check it any time:

```
curl -i http://127.0.0.1:41339/health_check     # healthy → HTTP 200, empty body
```

A local server runs **single-node** with an ephemeral self-signed cert and **auth disabled** — fine
for localhost. ugit's server keeps your data **durable** under the data folder's `store/`, so repos
survive restarts.

**For a team**, the server is shared infrastructure (a durable store, real TLS cert, auth enabled).
Everyone points their clones at the same `lore://` URL. Auth uses JWT/OIDC — authenticate the CLI
from the repository menu → **Log In to Server…**, which opens your browser, or on the command line
with `lore login`. **Log Out** is in the same menu.

---

## 3. Put an existing game project under Lore

Say you have `D:\games\MyGame` full of source and assets and no version control yet.

1. Make sure the server is running (Part 2).
2. In ugit: **File → Init New Repository…**, then pick the folder `D:\games\MyGame`.
3. In the dialog, choose **Lore** (the type radio at the top):
   - **Server URL:** `lore://127.0.0.1:41337/`
   - **Repository Name:** `MyGame` (the dialog shows the full `lore://…/MyGame` it will create)
   - Click **Create**.
4. ugit creates the repo on the server and a `.lore/` in your folder, then opens it as a violet
   **Lore tab**. Your existing files show up as untracked.
5. In the **Changes** view, click **Stage all**, type a message ("Import existing project"), and
   **Commit**. Then **Push** to publish it to the server.

Now teammates can clone `lore://<server>/MyGame` and you're all working against the same repo.

> Large/binary assets (textures, geometry, etc.) are committed like anything else — Lore chunks
> them content-addressably. You don't need LFS or special config.

---

## 4. Tour of the Lore panel

**Toolbar:** Refresh · Sync · Push · and three view toggles — **Changes**, **Files**,
**Graph** (the active one is highlighted). On the right, the **sync gauge** shows
`local rev ⇄ remote rev`, colored green when in sync, amber when ahead/behind — your at-a-glance
"am I up to date with the server?" indicator. The dot beside it is green while ugit is listening to
the server: when someone pushes, locks a file or adds a branch, the panel updates by itself.

### Changes view (the commit flow)
- **Changes not staged** / **Staged for commit** lists. Each row has **Stage/Unstage** and
  **Lock/Unlock**. Click a file to see its diff (text) on the right. Right-click for more —
  **Discard** (revert a file to the committed revision), **Stash**, and **Ignore** (see Parts 13–14).
- **Ignore whitespace** above the diff hides changes that are only spacing.
- **Moved files:** Lore doesn't detect moves made outside it, so they show up as one deleted and one
  added file. Select both (Ctrl+click), right-click and choose **Stage as Move** to keep the file's
  history.
- A **commit box** at the bottom; commit creates a new local revision (push to publish), then shows
  what was committed and how much was stored.
- **Stashes** section: set aside work-in-progress and restore it later (Part 13).
- **Branches** in the sidebar: switch by clicking and **+ New** to create. Branches that are only on
  the server are listed too; clicking one fetches it. Right-click a branch for more: **Merge into
  \<current\>**, **Diff against \<current\>** (lists
  what that branch has that the current one doesn't — click a file to diff it), protect/unprotect,
  archive, and **Edit Metadata…** (key/value attributes on the branch).
- **Metadata** is editable as key/value pairs at every level: the **repository** (repo **…** menu →
  **Repository Metadata…**), a **branch** (right-click → **Edit Metadata…**), the **revision**
  you're about to commit (the **Metadata…** button by the commit box), and a **file** (Files tree →
  **File Metadata…**). Right-click any past revision → **View Metadata…** to inspect it. Revisions
  and files are editable only while *staged* (Lore sets their metadata pre-commit); repository and
  branch metadata can be edited any time.
- **Locks** section: every locked file with its owner; release from here.
- **Sparse view** section: view/edit the `.lore/view` filter (see below).
- **Links / Layers** sections: compose sub-repositories (Part 10).
- **Bisect** section: binary-search history for the revision that introduced a change (Part 12).
- **History** (right): click a revision to see its changed files. Right-click one to **Sync to** it,
  **Reset Branch to Here**, start a **New Branch from Here**, **Cherry-pick**, **Revert**, or **Amend**
  the latest message.

### Files view (the repository tree) — the default
The working set as a **sparse tree of the repo** (like a Perforce depot/workspace tree):
- Folders expand **lazily** (children load on demand), so huge projects stay responsive.
- Each row shows the **size**, a **🔒 lock owner** if locked, and a **change marker** (A/M/D)
  if modified. Files that exist in the repo but aren't checked out on disk (sparse or bare clone)
  are dimmed and tagged **☁ not fetched** — selecting one still previews it, and right-clicking
  offers **Check out (fetch to disk)** to pull it down. See Part 8.
- Select a file to see, on the right: its **info** (size/hash/status), an **image preview** (for
  png/jpg/etc.) or a **binary asset card** (for other binaries) or a **text diff**, and its
  **per-file history** — click a revision to diff that asset at that point in time. **Blame** shows who
  last changed each line of a text file.
- Right-click a file → **Dependencies…** to view and edit Lore's per-file dependency graph (the
  files it depends on, and the files that depend on it). These edges drive dependency-based
  selective clone/sync.

### Graph view
A lane-based **revision graph** across branches, with merges shown, and **HEAD** / **remote**
markers so you can see exactly what's local-only (unpushed) versus on the server.

### Repository menu (the **…** by the repo name)
- Open the folder in the file explorer, editor or console, and copy its path or URL.
- **Recent Activity…** — pushes, locks and new branches on the server since you opened the tab.
- **Repository Metadata…**, **Repository Info…**, **Find Revision…** (by number or metadata `key`/
  `key=value` — jumps to the match).
- **Unmergeable File Types…** — which extensions need a lock before editing (Part 9).
- **Rename Repository…** — changes the name on the server. Existing working copies keep working.
- **Verify Repository** (consistency check), **Run Garbage Collection**, **Clean Working Directory…**.
- **List Instances…** and **Clone Working Copy…** — make another working copy at the same revision,
  including your local changes. This needs a shared store (Part 11).
- **Log In to Server…**, **Log Out**.
- **Reset to Server…** — go back to the server's version of the branch.

---

## 5. Working day to day

A typical loop:

1. **Sync** to get the latest from the server (the gauge turns green / "in-sync").
2. Make changes. For **binary assets you'll edit, lock them first** (see Part 6).
3. In **Changes**, Stage the files and **Commit** with a message (this is local).
4. **Push** to publish your revision to the server. The sync gauge returns to in-sync.

For larger work, create a **branch**, commit there, and **Merge** it back — resolving any text
conflicts with the resolver (Part 7).

---

## 6. Multiple people on one project (the Lore way)

This is where Lore's centralized, lock-oriented model matters. From Lore's perspective:

- **The server is the single source of truth.** Everyone clones the same `lore://` repo and
  reconciles through it — there is no peer-to-peer sharing. Your local commits aren't visible to
  anyone until you **Push**; you see others' work when you **Sync**.

- **Lock unmergeable assets before editing.** Two people can't meaningfully merge a binary
  file or a texture. The Lore workflow is **exclusive locking**: before editing such a file,
  select it and click **Lock**. Everyone else sees `🔒 <your name>` on that file in the Files
  tree and Changes list, so they know not to touch it. Commit, push, then **Unlock**. (On the
  auth-disabled dev server there are no identities, so locks show no owner.)

- **Text can branch and merge.** Source code and other text can be worked on in parallel
  branches and merged; conflicts are resolved per-hunk (Part 7).

- **Stay in sync.** The sync gauge tells each person whether they're behind the server. Sync
  often; push when you've committed something others need. If you try to push and you're behind,
  sync first.

- **Sparse clones for big projects.** Nobody needs the whole multi-hundred-GB project on disk.
  Use a **sparse view** so each person clones only their area (see Part 8). Lazy fetch pulls
  assets on demand.

Concrete example — an artist and a programmer share `MyGame`:
- The **artist** locks `Content/Meshes/hero.glb`, edits it in their DCC tool, commits, pushes,
  unlocks. The programmer saw the lock the whole time and left it alone.
- The **programmer** edits `Source/*.cpp` on a `feature/ai` branch, commits, pushes the branch,
  then merges to `main` — resolving any `.cpp` conflicts in the resolver.
- Both **Sync** regularly; the gauge keeps them honest about being current.

---

## 7. Resolving merge conflicts

When you **Merge** a branch and text files conflict, the panel enters a merge state. (**Cherry-pick**
and **Revert** work the same way.)
- A **merge banner** appears (with the incoming revision and an **Abort merge** button).
- A **Conflicts** section lists the conflicted files. Per file you can quick-resolve with
  **Mine** / **Theirs**, or click **Resolve…** to open the **interactive 3-way resolver**.
- In the resolver, each conflict block shows **Ours / Base / Theirs**; pick one (or *both*) per
  block, or switch to **Text edit** for a manual merge. A live preview shows the result.
- Save resolves that file. When all conflicts are resolved, the commit button becomes
  **Complete merge**.

(Binary conflicts shouldn't happen if you locked the asset — that's the point of locking.)

---

## 8. Sparse clones & views (checking out part of a big repo)

A Lore working copy can hold just a **subset** of a huge repository — you don't need the whole
multi-hundred-GB project on disk. Which files get materialized is controlled by a **view filter**:
a gitignore-style file stored at `.lore/view`.

The filter reads top-down:

- `/*` — exclude everything.
- `!/path/` — **re-include** a folder and everything in it. `!/path/*.ext` re-includes files by type.

The leading `/` ties a pattern to the top of the repository. When several patterns match a file, the
last one wins.

So you typically start by excluding everything, then add back the areas you want:

```
/*
!/Content/*.ts
!/Content/*.material
```

That checks out only the `.ts` scripts and `.material` files under `Content/`. (Cloning the
56-file `TPS_Demo` with that filter materializes just the 10 matching files.) Anything excluded
is simply absent — and because Lore knows it's *outside your view*, those files do **not** show
up as changes. A blank filter means a full checkout.

### Clone sparsely from the start

This is the normal way to get a partial checkout:

1. **File → Clone…**
2. Pick **Lore** (auto-selected once the URL starts with `lore://` or `lores://`).
   - **Repository URL:** `lore://127.0.0.1:41337/TPS_Demo`
   - **Parent Folder / Name:** where to put the local folder.
3. Under **What to check out**, choose **Only these paths (sparse)** and list the folders, files or
   patterns you want, one per line, such as `Content/Characters` or `Content/*.material`. ugit writes
   the filter for you.
4. **Clone.** Only the matching files are fetched and written.

From the CLI this is `lore repository clone <url> <path> --view <file>` (the file must be
BOM-free; ugit handles that for you).

### Change the view later

Open the repo, go to the sidebar's **Sparse view** section, and click **Edit**. Set the
gitignore-style filter and click **Apply**. ugit fetches newly included files and removes excluded
ones right away, staying on the same revision. If a file that would be removed has local edits,
nothing changes and ugit tells you which file it is. Commit or unstage anything staged first.

### "Bare" clones

The Clone dialog also offers a **Metadata only (bare)** option. A bare clone fetches the latest
**revision tree** but **zero files** — it's for inspecting history or tooling, not day-to-day
editing. Every path still appears in the **Files** tree (it's read from the revision tree, not
from disk), each dimmed and tagged **☁ not fetched**; clicking one previews its content streamed
from the store.

To turn a bare clone into a working one, check out the folders you need from the **Files** tree
(below). For normal work, prefer a **full** or **sparse** clone over bare.

### Browsing and checking out un-fetched files

In any sparse or bare clone, files that live in the repository but aren't checked out on disk show
up dimmed with a **☁ not fetched** tag in the Files tree. You can still **select one to preview**
it — ugit streams that single file's content from the store at the current revision without
materializing it.

To actually pull a file onto disk, **right-click it in the Files tree → Check out (fetch to
disk)** (or **Check out folder** on a directory). ugit adds the path to your sparse view and
fetches just that, on the revision you're on. Your local edits are left alone. The row loses its
**☁ not fetched** tag once it's on disk. You can also edit the **Sparse view** filter directly to pull
a whole set at once.

---

## 9. Locks (Perforce-style exclusive checkout)

Some files can't be merged — a binary data file, a texture, a packed mesh. Lore's answer is the
same as Perforce's: **lock the file before you edit it** so nobody else can commit a conflicting
change. Part 6 covers *why* this matters for a team; this section is the *how* in ugit.

**Locking and unlocking.** Select a file (in either the **Changes** list or the **Files** tree)
and use **Lock** / **Unlock** — both are on each row's controls and on the right-click menu (you
can multi-select in the Files tree to lock several at once). Under the hood ugit runs
`lore lock acquire <paths>` / `lore lock release <paths>`.

**Seeing who holds what.** Locked files show a **🔒 with the owner's name** wherever they appear
— the Changes list, the Files tree, and a dedicated **Locks** section in the Changes sidebar that
lists every lock in the repo. The Locks section is your "what's checked out right now" board;
release a lock from there too. (ugit reads this from `lore lock query`.)

**Being asked to lock.** Lore knows which file types can't be merged. When you change one without
holding its lock, the Changes view marks it **unmergeable** and offers a **Lock** button, or warns you
that someone else has it locked. Set the types for the whole repository from the repository menu →
**Unmergeable File Types…**, or decide for a single file from its menu in the **Files** tree.

**The flow.** Lock → edit → Stage → Commit → Push → **Unlock**. Hold the lock only while you're
actively changing the file, and release it as soon as you've pushed so teammates can take their
turn.

> On the auth-disabled dev server a lock has no owner (there's no identity to attribute it to). An
> authenticated server reports who holds it.

---

## 10. Links & Layers (composing repositories)

Big projects are rarely one repository. Lore composes them two ways — both surfaced in the
**Changes** sidebar, each with a **+ Link** / **+ Layer** form and a list with **Remove**.

### Links — pinned sub-repository mounts (like submodules)

A **link** mounts a subtree of *another* Lore repo at a path inside this one, **pinned** to a
branch or a specific revision. It's part of your repository's committed structure, so everyone who
clones gets the same composition at the same pin — the Lore equivalent of a git submodule.

In the **Links** section click **+ Link** and fill in:
- **mount path** — where it appears in this repo, e.g. `vendor/SharedArt`.
- **repository URL** — `lore://host:port/SharedArt`.
- **source path** — which subtree of that repo to mount (default `/`, the whole thing).

ugit runs `lore link add <mount> <url> <source>` (pin defaults to the latest revision on the
linked repo's main branch). Use a link when you want a **stable, shared dependency** — a common
asset library, an engine module — that updates only when you deliberately re-pin it: each link row
has a **Re-pin…** button (prompt for a branch or revision; blank = latest on the current branch).

### Layers — local overlays

A **layer** overlays another repository's content on top of yours at a path, resolved **locally**
rather than pinned into the committed tree. Layers can be matched to revisions by a **metadata
key**, which makes them useful for variant/stream-style composition (overlay the matching slice of
another repo).

In the **Layers** section click **+ Layer** and fill in:
- **mount path** — where the overlay applies.
- **repository** — the layer repo's URL, or its **id or name** on the same server.
- **source path** — subtree to overlay (default `/`).
- **metadata key** (optional) — match the layer's revision by this metadata key (variant/stream
  composition).

ugit runs `lore layer add <path> <repository> <source> [--metadata <key>]`.

**Rule of thumb:** reach for a **link** when the dependency should be **pinned and shared with
everyone** (committed composition); reach for a **layer** when you want a **local overlay**,
optionally matched by metadata. Both are advanced features — most day-to-day work touches neither.

---

## 11. Shared store (one content store for many worktrees)

If you keep several worktrees of the same project on one machine, each clone normally stores its
own copy of the content under `.lore/`. A **shared store** is a single on-disk content store that
many worktrees draw from, so they don't each duplicate it. Because Lore deduplicates fragments,
even *similar* files share the parts they have in common — not just byte-for-byte duplicates.

Manage stores from **File → Lore Shared Stores…**:

- **Configured stores** — lists each store (the server it backs, its on-disk path, and whether it
  exists), read from `lore shared-store info`.
- **Create a store** — give a **Server URL** (`lore://host:port`) and optionally a location, and
  whether to make it the **default** for that server. Runs `lore shared-store create`.
- **Use the shared store automatically for new clones** — toggles `lore shared-store
  set-use-automatically`; when on, clones use the default store without any extra option.

Then, when cloning a Lore repo (**File → Clone…**), tick **Use shared store** to clone against the
default store (`clone --use-shared-store`) instead of duplicating its content. Create the store
first if you haven't — the option needs a default store to draw from.

---

## 12. Finding when a change appeared (bisect)

When something broke but you don't know which revision introduced it, **bisect** binary-searches
the history for you. Lore's bisect is a *step* search: it syncs your working tree to the midpoint
between a known-good and known-bad revision, you test it and say which side it's on, and it
narrows — `log₂(n)` steps instead of checking every revision.

In the **Changes** sidebar's **Bisect** section:

1. Pick **Good** — the latest revision you know *doesn't* have the problem.
2. Pick **Bad** — the earliest revision you know *does*.
3. Click **Start bisect.** ugit syncs the working tree to the midpoint and asks *"Does this
   revision contain the change?"*
4. Test the working tree, then click **Contains it (bad)** or **Clean (good)**. ugit re-bisects the
   narrower range and repeats.
5. When the range collapses to one revision, the panel reports **the first revision with the
   change**. Click **Reset** (or **Done**) to stop.

> Each step changes what's checked out (it syncs to the revision under test), so the sync gauge and
> Files view follow along. Finish or **Reset** the bisect to return to normal work.

---

## 13. Stash (set work aside)

Lore has **no native stash**, so ugit emulates one locally: a stash captures the bytes of selected
(or all) changed files and rolls those files back, giving you a clean tree to do something else;
later you restore them. Stashes live under `.lore/stashes/` — they're **local-only** (never pushed)
and invisible to Lore's own operations.

- **Create:** the toolbar **Stash** button (or right-click a changed file → **Stash**) opens a
  dialog for a short name + optional description, with a **keep** checkbox (stash a copy but leave
  the working tree as-is).
- **Restore:** in the **Stashes** sidebar section, click a stash to see its contents; double-click
  or right-click → **Apply…** to restore it (with a **pop** option to delete it after applying).
- **Manage:** right-click a stash to **Rename** or **Delete**.

Because stashes are a ugit-side convenience (not a Lore feature), they don't sync between machines —
they're for parking local work in progress.

---

## 14. `.loreignore` (keeping files out of the repo)

`.loreignore` is Lore's **outbound** filter — gitignore-style patterns for files that should *never*
be committed/pushed (build output, local caches, secrets). It's the complement of the **sparse
view** (Part 8), which is the *inbound* filter for what you check out.

In the **Files** tree or the **Changes** list, right-click a file or folder → **Ignore**:
**Ignore file**, **Ignore \*.ext**, **Ignore folder**, or **Ignore custom pattern…**. ugit appends
the pattern to `.loreignore` (BOM-free). `.loreignore` itself is tracked, so committing it shares
the ignore rules with the team.

---

## 15. Troubleshooting & known limits

| Symptom | Fix |
| --- | --- |
| Panel shows a connection error | Server not running — start one via **File → Local Lore Server** (Part 2). |
| Tab opens the git view, not Lore | The folder has no `.lore/` (wrong folder, or not created yet). |
| "lore not recognized" / spawn error | Set the **Lore Executable Path** in Settings, or set `$env:LORE_BIN` / put `lore` on PATH. |
| `Stage` did nothing from the CLI | The CLI resolves paths against the current directory; the GUI handles this for you. |
| Locks show no owner | Expected on the auth-disabled dev server. |
| ugit says Lore is too old | Update it in **Settings → Lore** (Part 2). |
| "Failed to read state data" when cloning | The server's store is missing that data, for example because the server was ended right after a push. Push again from a working copy that has it. |
| Sparse clone fetched everything | The view filter was empty or didn't start with `/*`. Excludes-then-`!`re-includes; a blank box = full checkout. |

**Not yet in the GUI** (Lore capabilities ugit doesn't surface):

- **Logging in with a token** — ugit logs in through the browser. For a token, use `lore login` on the
  command line and ugit reuses it. Neither is verified against a secured server.
- **Dependency-based selective clone/sync** — the per-file dependency graph is editable (Part 4),
  but cloning/syncing *by* it (`--root-file`, `--dependency-tag`) and other advanced clone modes
  (such as virtual file systems) aren't exposed.
- **Partitions** — no client CLI surface (server-admin scope).
- **Destructive / niche operations** — `repository delete`, `file obliterate`, `file hash`,
  `branch latest`, and `revision restore` (which errors on a basic test) are left out.
