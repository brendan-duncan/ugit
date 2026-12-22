[Overview](README.md)

# DiffViewer

The DiffViewer displays changes between files, showing what was added, removed, or modified. It's shown when you select a file in the Unstaged or Staged files list.

---

## Overview

The DiffViewer shows:

| Content Type | Description |
|--------------|-------------|
| **Text files** | Syntax-highlighted diff with line-by-line or side-by-side view |
| **Image files** | Visual comparison with side-by-side, swipe, or difference modes |
| **Audio and video files** | A player for each version, with waveforms for audio |
| **3D models** | An interactive 3D view of each version |
| **Markdown files** | Text diff, or the rendered page |
| **CSV and TSV files** | A table with the changed cells marked |
| **PDFs, fonts and Jupyter notebooks** | Each version as it looks when opened |
| **Binary files** | Notification that diff isn't available |

---

## Text File Diffs

### View Modes

You can switch between diff view modes:

- **Line-by-Line** — Shows changes in a single column, with additions and deletions marked
- **Side-by-Side** — Shows original and modified versions next to each other

> 💡 Change the default view mode in **View → Diff View Mode**

### Understanding the Diff

| Symbol | Meaning |
|--------|---------|
| **Red line** | Content was removed |
| **Green line** | Content was added |
| **Line numbers** | Show where changes occur in the file |

### Diff Chunks

Changes are grouped into "chunks" — contiguous sections of changes. Each hunk shows:

- The range of lines affected (e.g., `@@ -10,5 +10,7 @@`)
- The actual changes within that section

---

## Image Diffs

When you select an image file, ugit provides three comparison modes. Besides the usual
web formats (PNG, JPG, GIF, SVG, WebP...), it reads TGA, TIFF, PSD, EXR, HDR and DDS.
EXR and HDR images are shown at their normal exposure, with anything brighter than white
clipped. PSDs show the flattened image saved in the file.

### Side-by-Side

Shows the original and modified images next to each other.

![Image Difference: Side-by-Side](images/image_diff_side_by_side.png)

- **Left panel** — The old version: the staged one if you're looking at an unstaged file, HEAD if it's a staged one, or the parent commit
- **Right panel** — The new version

### Swipe

A single view with a draggable divider:

![Image Difference: Swipe](images/image_diff_swipe.png)

- **Left of bar** — Original image
- **Right of bar** — Modified image
- **Drag** the handle left or right to compare different areas

### Difference

Shows a computed difference image:

![Image Difference: Difference](images/image_diff_difference.png)

- **Black pixels** — No change
- **Colored pixels** — Areas that differ
- The more different the pixel, the brighter it appears

This helps identify exactly what changed in an image.

---

## Media Previews

Many files are shown as what they are instead of as text or "binary", with the old
and new versions together. This works for local changes, commits, stashes, file history,
and **Browse Files at This Commit**. Files stored in Git LFS are previewed too, which
may download the version being looked at.

| Type | Formats |
|------|---------|
| **Audio** | MP3, WAV, OGG, Opus, M4A, AAC, FLAC |
| **Video** | MP4, M4V, MOV, WebM, OGV (depending on the codec) |
| **3D models** | glTF/GLB, FBX, USD/USDA/USDC/USDZ, OBJ, STL, PLY |
| **Markdown** | MD |
| **Tables** | CSV, TSV |
| **Documents** | PDF |
| **Fonts** | TTF, OTF, WOFF, WOFF2 |
| **Notebooks** | Jupyter (IPYNB) |

Files over 256 MB aren't previewed.

### Audio

Both waveforms are drawn to the same time scale, and the parts that differ are in
another color. Inserting or removing time shifts everything after it, so all of that
counts as different. Click a waveform to move to that point. Recordings over 20 minutes
have a player only.

### Tables

The two versions are combined into one table. Changed cells show the old value struck
through before the new one; added and removed rows and columns are green and red. The
first row is taken as the headings, and columns are matched by them. **Changed Rows
Only** hides the rest.

### Notebooks

Cells are shown with their saved outputs; nothing is run. A bar beside a cell marks it
as changed, added or removed. A cell that was only run again, with the same result,
isn't marked.

### 3D Models

Drag to rotate, right-drag to pan, and scroll to zoom. Both versions share the same
camera and scale, so a change in size is visible. The toolbar has a wireframe mode
and plays the model's animations, if it has any.

Textures and other files a model refers to are read from the same version as the
model. Any that can't be found are listed above it. USD files that are built from
other USD files only show what's in the file itself, unless they're packaged as USDZ.

### Source and Preview

Markdown, CSV, TSV, notebook, glTF, OBJ and USDA files are text as well, so they have **Source** and
**Preview** buttons below the diff to switch between the two.

Images from the internet aren't loaded in Markdown and notebook previews. Links in
previews open in your browser.

---

## Chunk Actions

When you hover over a diff chunk, action buttons appear:

![Diff View Chunk Actions](images/diff_view_chunk_stage_discard.png)

| Action | Description |
|--------|-------------|
| **Stage** | Stage only this chunk |
| **Discard** | Discard changes in this chunk |

> ⚠️ **Warning:** Discarding changes cannot be undone.

---

## Conflict Resolution

When viewing a conflicted file during a merge, the DiffViewer shows conflict markers:

```
<<<<<<< HEAD
Your changes
=======
Incoming changes
>>>>>>> branch-name
```

Use the conflict resolution controls to choose which version to keep:

![Conflict Resolution Controls](images/diff_view_merge_conflict.png)

1. Select ** Ours** or **Theirs** 
2. Click **Merge** to resolve with that version
3. Or click **Merge in VS Code** to open in your editor

---

## Keyboard Shortcuts

| Action | Shortcut |
|--------|----------|
| Refresh diff | `F5` |

---

## Tips

### Review Before Committing

Always review your changes in the DiffViewer before staging and committing. This ensures you're including exactly what you intend.

### Check Image Changes

For images, use the **Difference** mode to spot subtle changes that might be hard to see otherwise.

### Use Chunk Staging

For large files, you can stage or discard individual chunks rather than the entire file.

---

## Troubleshooting

### "No changes to display"

This can happen when:
- The file hasn't been modified
- The file is binary and Git can't compute a diff
- The file was deleted

### Image Not Loading

- Check that the file exists in the working directory
- Verify you have permission to read the file

### Diff Shows Wrong Content

If you expect to see changes but don't:
1. Click on the file in the file list to refresh
2. Check if the file was accidentally staged
3. Try switching between view modes

---

## Related

- [Local Changes](local_changes.md) — Managing staged and unstaged files
- [Branches](local_branches.md) — Working with local branches
- [Merging](local_branches.md#merging-branches) — Merging branches
