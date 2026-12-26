# Lore CLI output samples

Captured from `lore 0.16.0` against a local `loreserver 0.16.0` on 2026-12-26, Windows. ugit reads
Lore's JSON events; [loreParsers.ts](../src/lore/loreParsers.ts) maps them to ugit's types. Lore's
output isn't a stable contract before 1.0, so check these again when raising the minimum version
(`LORE_MIN_VERSION` in [loreProcess.ts](../src/lore/loreProcess.ts)).

- With `--json`, a command prints one event per line, as `{"tagName", "data"}`. The last one is
  `complete`, whose `data` holds the exit `status` and an `error` with a code and message.
- A command line that Lore can't parse gives plain text on stderr and exit code 2, even with `--json`.
- Every command is run with `--non-interactive -P`. File arguments are resolved from the current
  directory, not from `--repository`, so ugit runs Lore from the repository's root.
- `metadata` events describe the entry before them.
- An all-zeros signature means "none".
- `action` is one of `keep`, `add`, `delete`, `move` and `copy`. A modified file is a `keep` that is
  dirty, staged or listed in a delta.
- Without `--scan`, `status` reports only what an earlier scan found.
- `stage move` lists the destination as a staged delete too, if a scan had already found it as a new
  file. `LoreClient.stageMove` avoids that.
- Merges that Lore makes itself, such as in a `sync`, have an empty message.

Below, only the first event of each kind is shown, long lines are cut short, and `complete`, `log`
and `filterExclude` events are left out.

## Status

```
$ lore --json status --scan
{"tagName":"repositoryStatusRevision","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","branchName":"main","revision":"649366e6cb03428a2c9bffaaed92b13cd59e6f775b21aab6565d98baf83c6afe","revisionNumber":4,"revisionStaged":"0000000000000000000000000000000000000000000000000000000000000000","revisionMerged":"0000000000000000000000000000000000000000000000000000000000000000","revisionMergedParentBranch":"0000000000000000000000000000000000000000000000000000000000000000","revisionLocal":"649366e6cb03428a2c9bffaaed92b13cd59e6f775b21aab6565d98baf83c6…
{"tagName":"repositoryStatusFile","data":{"path":"readme.txt","size":29,"action":"keep","type":"file","flagStaged":false,"flagMerged":false,"flagConflict":false,"flagConflictUnresolved":false,"flagConflictAutomerged":false,"flagConflictMine":false,"flagConflictTheirs":false,"flagDirty":true,"fromPath":""}}
{"tagName":"repositoryStatusSummary","data":{"adds":1,"deletes":0,"modifies":1,"moves":0,"copies":0,"hashChecks":0,"mtimeMatches":6}}
```

## Stage

```
$ lore --json stage -- n.txt readme.txt
{"tagName":"fileStageBegin","data":{"pathCount":2}}
{"tagName":"fileStageProgress","data":{"count":{"directoryModifyCount":0,"directoryAddCount":0,"directoryDeleteCount":0,"directoryMoveCount":0,"fileModifyCount":0,"fileAddCount":0,"fileDeleteCount":0,"fileMoveCount":0,"totalCount":0}}}
{"tagName":"fileStageFile","data":{"fromPath":"","path":"n.txt","action":"add"}}
{"tagName":"fileStageEnd","data":{"count":{"directoryModifyCount":0,"directoryAddCount":0,"directoryDeleteCount":0,"directoryMoveCount":0,"fileModifyCount":1,"fileAddCount":1,"fileDeleteCount":0,"fileMoveCount":0,"totalCount":2}}}
{"tagName":"fileStageRevision","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","revision":"49b9a51583889902ab5e53b12d8eb19d2777b9b7d37c0c1a5a9f3f88c7ebf68e"}}
```

## Diff

```
$ lore --json diff -- readme.txt
{"tagName":"fileDiff","data":{"path":"readme.txt","patch":"--- readme.txt@4\n+++ readme.txt\n@@ -1,3 +1,4 @@\n hello\n WORLD\n third line\n+extra\n","action":"keep"}}
```

## Commit

```
$ lore --json commit --stats -- Sample
{"tagName":"revisionCommitBegin","data":{"unused":0}}
{"tagName":"revisionCommitProgress","data":{"count":{"directoryCount":1,"directoryTotal":1,"fileCount":0,"fileTotal":2,"directoryDeleteCount":0,"fileModifyCount":0,"fileDeleteCount":0,"bytesTransferred":0,"bytesTotal":31,"discoveryComplete":true}}}
{"tagName":"revisionCommitEnd","data":{"count":{"directoryCount":1,"directoryTotal":1,"fileCount":2,"fileTotal":2,"directoryDeleteCount":0,"fileModifyCount":2,"fileDeleteCount":0,"bytesTransferred":31,"bytesTotal":31,"discoveryComplete":true}}}
{"tagName":"revisionCommitRevision","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","revisionNumber":5,"parent":"649366e6cb03428a2c9bffaaed92b13cd59e6f775b21aab6565d98baf83c6afe","parentOther":"0000000000000000000000000000000000000000000000000000000000000000"}}
{"tagName":"metadata","data":{"key":"branch","value":{"tagName":"context","data":"e726318bbc3fd75ac8733a7e030cc35b"}}}
{"tagName":"metadata","data":{"key":"timestamp","value":{"tagName":"numeric","data":1798307802956}}}
{"tagName":"metadata","data":{"key":"message","value":{"tagName":"string","data":"Sample"}}}
{"tagName":"metadata","data":{"key":"created-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"metadata","data":{"key":"committed-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"revisionCommitStats","data":{"files":{"added":1,"modified":1,"deleted":0,"moved":0,"copied":0,"directoriesDeleted":0,"filesRead":2,"bytesTransferred":31,"files":2,"fileBytes":31},"fragments":{"fragmentsProduced":12,"fragmentContentBytes":115873,"fragmentsDeduplicated":0,"deduplicatedContentBytes":0,"fragmentsProcessed":12,"processedContentBytes":115873,"dataFragments":12,"dataPayloadBytes":1726,"dataContentBytes":115873,"fragmentlists":0,"fragmentlistPayloadBytes":0,"noPayloadFragments":0,"noPayloadContentBytes":0,"localWrites":12,"localMetadataWrites":2,"localPayloadWrites":10,…
```

## History

```
$ lore --json history 1
{"tagName":"revisionHistory","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b"}}
{"tagName":"revisionHistoryEntry","data":{"revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","revisionNumber":5,"parent":["649366e6cb03428a2c9bffaaed92b13cd59e6f775b21aab6565d98baf83c6afe","0000000000000000000000000000000000000000000000000000000000000000"]}}
{"tagName":"metadata","data":{"key":"branch","value":{"tagName":"context","data":"e726318bbc3fd75ac8733a7e030cc35b"}}}
{"tagName":"metadata","data":{"key":"timestamp","value":{"tagName":"numeric","data":1798307802956}}}
{"tagName":"metadata","data":{"key":"message","value":{"tagName":"string","data":"Sample"}}}
{"tagName":"metadata","data":{"key":"created-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"metadata","data":{"key":"committed-by","value":{"tagName":"string","data":"bob"}}}
```

## Revision detail

```
$ lore --json revision info --delta
{"tagName":"revisionInfo","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","revisionNumber":5,"parent":["649366e6cb03428a2c9bffaaed92b13cd59e6f775b21aab6565d98baf83c6afe","0000000000000000000000000000000000000000000000000000000000000000"]}}
{"tagName":"metadata","data":{"key":"branch","value":{"tagName":"context","data":"e726318bbc3fd75ac8733a7e030cc35b"}}}
{"tagName":"metadata","data":{"key":"timestamp","value":{"tagName":"numeric","data":1798307802956}}}
{"tagName":"metadata","data":{"key":"message","value":{"tagName":"string","data":"Sample"}}}
{"tagName":"metadata","data":{"key":"created-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"metadata","data":{"key":"committed-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"revisionInfoDelta","data":{"path":"readme.txt","size":29,"action":"keep","flagModify":true,"flagMerged":false,"flagFile":true,"fromPath":""}}
```

## Blame

```
$ lore --json file audit readme.txt
{"tagName":"fileAudit","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","lineFirst":4,"lineLast":4,"outcome":"attributed"}}
```

## File history

```
$ lore --json file history readme.txt
{"tagName":"fileHistory","data":{"path":"readme.txt","repository":"01a2b373dc3971809c5a657ef9f9a810","revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","revisionNumber":5,"parent":["649366e6cb03428a2c9bffaaed92b13cd59e6f775b21aab6565d98baf83c6afe","0000000000000000000000000000000000000000000000000000000000000000"],"address":"d7f00f1b4d149bed724dc6d6f5caf727a44c55a5f14f445a6b477a0331d8b1b0-01a2b374376974bc85b165a13df4147f","size":29,"action":"keep","fromPath":""}}
{"tagName":"metadata","data":{"key":"branch","value":{"tagName":"context","data":"e726318bbc3fd75ac8733a7e030cc35b"}}}
{"tagName":"metadata","data":{"key":"timestamp","value":{"tagName":"numeric","data":1798307802956}}}
{"tagName":"metadata","data":{"key":"message","value":{"tagName":"string","data":"Sample"}}}
{"tagName":"metadata","data":{"key":"created-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"metadata","data":{"key":"committed-by","value":{"tagName":"string","data":"bob"}}}
```

## Branches

```
$ lore --json branch list
{"tagName":"branchListBegin","data":{"location":"local"}}
{"tagName":"branchListEntry","data":{"location":"local","id":"e726318bbc3fd75ac8733a7e030cc35b","name":"main","category":"","latest":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","stack":[],"creator":"","created":1798307076951,"isCurrent":true,"archived":false}}
{"tagName":"branchListEnd","data":{"location":"local","count":1}}
```

## Remote branches

```
$ lore --json branch list --remote
{"tagName":"branchListBegin","data":{"location":"remote"}}
{"tagName":"branchListEntry","data":{"location":"remote","id":"e726318bbc3fd75ac8733a7e030cc35b","name":"main","category":"","latest":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","stack":[],"creator":"<unknown>","created":1798307044414,"isCurrent":false,"archived":false}}
{"tagName":"branchListEnd","data":{"location":"remote","count":2}}
```

## Branch diff

```
$ lore --json branch diff main --source feature
{"tagName":"branchDiffBegin","data":{"sourceBranch":"01a2b3743a457766a1d890c99d45dc35","sourceBranchName":"feature","sourceRevision":"5b0b89f7545d49190c59f4eaf0f52ba53ad728b4b3d6acd8b3b8018808a01e82","targetBranch":"e726318bbc3fd75ac8733a7e030cc35b","targetBranchName":"main","targetRevision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","baseRevision":"d3e8023e15adce4eec46c5512308a589d5448feacd6980335ebadf732a4964b6"}}
{"tagName":"branchDiffChangeBegin","data":{"changesCount":0}}
{"tagName":"branchDiffChangeEnd","data":{"unused":0}}
{"tagName":"branchDiffConflictBegin","data":{"conflictsCount":1}}
{"tagName":"branchDiffConflict","data":{"sourceChange":{"action":"keep","path":"src/main.cpp","automerged":false,"fromPath":""},"targetChange":{"action":"keep","path":"src/main.cpp","automerged":false,"fromPath":""}}}
{"tagName":"branchDiffConflictEnd","data":{"unused":0}}
{"tagName":"branchDiffEnd","data":{"unused":0}}
```

## Tree

```
$ lore --json repository dump --max-depth 1
{"tagName":"repositoryDumpBegin","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb"}}
{"tagName":"repositoryStateDump","data":{"revisionNumber":5,"revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","treeHash":"493fad01f14e66104d2aae6841a99f0fa62681204bfc0dd9dacfe12cffde0f22","treeSize":5114}}
{"tagName":"repositoryStateDumpNode","data":{"name":"n.txt","id":12,"parent":0,"sibling":5,"mode":0,"size":2,"flags":1,"typeData":"addr 44c77418e27569db9213c6b43d9049ecffb5496f7d0e3d4254bb68410adecc3e-01a2b37f6f537584be4e957ca2634ef7"}}
{"tagName":"repositoryDumpEnd","data":{"unused":0}}
```

## Locks

```
$ lore --json lock query
{"tagName":"lockFileQueryBegin","data":{"count":1}}
{"tagName":"lockFileQuery","data":{"branch":"e726318bbc3fd75ac8733a7e030cc35b","path":"assets/big.uasset","owner":"<unknown>","lockedAt":1798307473520}}
```

## Instances

```
$ lore --json repository instance list
{"tagName":"repositoryInstance","data":{"instanceId":{"data":[1,162,179,116,91,67,117,91,182,227,183,3,46,142,185,82]},"path":"D:/work/demo","branchName":"main","branch":"e726318bbc3fd75ac8733a7e030cc35b","revision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","stale":0,"vfsType":"none","mountState":"notMounted"}}
```

## Sync

```
$ lore --json sync
{"tagName":"revisionSyncTarget","data":{"remote":"lore://127.0.0.1:41337","repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","branchName":"main","sourceRevision":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb","sourceRevisionNumber":5,"targetRevision":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","targetRevisionNumber":5,"isLatest":1,"local":0,"remoteAvailable":1,"remoteAuthorized":1,"remoteUnauthenticated":0}}
{"tagName":"branchMergeStartBegin","data":{"branch":"e726318bbc3fd75ac8733a7e030cc35b","revision":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","revisionNumber":5}}
{"tagName":"revisionSyncProgress","data":{"fileUpdate":0,"fileUpdateTotal":0,"fileDelete":0,"fileDeleteTotal":0,"fileAutomerge":0,"fileConflict":0,"bytesUpdate":0,"bytesUpdateTotal":0,"discoveryComplete":true}}
{"tagName":"branchMergeStartEnd","data":{"stats":{"fileUpdate":0,"fileUpdateTotal":0,"fileDelete":0,"fileDeleteTotal":0,"fileAutomerge":0,"fileConflict":0,"bytesUpdate":0,"bytesUpdateTotal":0,"discoveryComplete":true},"signature":"740b230d366b4573781ecdbc8990e68a1b04bdd8d7d7b3c57cc0c2236c383680","hasConflicts":0}}
{"tagName":"revisionCommitBegin","data":{"unused":0}}
{"tagName":"revisionCommitProgress","data":{"count":{"directoryCount":0,"directoryTotal":0,"fileCount":0,"fileTotal":0,"directoryDeleteCount":0,"fileModifyCount":0,"fileDeleteCount":0,"bytesTransferred":0,"bytesTotal":0,"discoveryComplete":true}}}
{"tagName":"revisionCommitEnd","data":{"count":{"directoryCount":0,"directoryTotal":0,"fileCount":0,"fileTotal":0,"directoryDeleteCount":0,"fileModifyCount":0,"fileDeleteCount":0,"bytesTransferred":0,"bytesTotal":0,"discoveryComplete":true}}}
{"tagName":"revisionCommitRevision","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","revision":"27d9a5d1bfea253b3521bc045b1d8f244f5aa7ef2ab22128d846ff6e01fadfc8","revisionNumber":6,"parent":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","parentOther":"6766bcc682ba448ab39e321f85004a2aa476b98d785a69f9f6095cf94240abfb"}}
{"tagName":"metadata","data":{"key":"branch","value":{"tagName":"context","data":"e726318bbc3fd75ac8733a7e030cc35b"}}}
{"tagName":"metadata","data":{"key":"merged-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"metadata","data":{"key":"timestamp","value":{"tagName":"numeric","data":1798307804067}}}
{"tagName":"metadata","data":{"key":"message","value":{"tagName":"string","data":""}}}
{"tagName":"metadata","data":{"key":"created-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"metadata","data":{"key":"committed-by","value":{"tagName":"string","data":"bob"}}}
{"tagName":"revisionSyncRevision","data":{"branch":"e726318bbc3fd75ac8733a7e030cc35b","revision":"27d9a5d1bfea253b3521bc045b1d8f244f5aa7ef2ab22128d846ff6e01fadfc8","revisionNumber":6,"flagMerge":false,"flagConflict":false}}
```

## Push

```
$ lore --json push
{"tagName":"branchPushStats","data":{"deduplicated":0,"copied":0,"put":0}}
{"tagName":"branchPush","data":{"remote":"lore://127.0.0.1:41337","repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","branchName":"main","remoteRevision":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","localRevision":"27d9a5d1bfea253b3521bc045b1d8f244f5aa7ef2ab22128d846ff6e01fadfc8","remoteHistory":0,"localHistory":1,"flagAlreadyPushed":false,"flagDefault":true,"flagLink":false,"flagLayer":false}}
{"tagName":"branchPushFragmentBegin","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","fragments":0,"bytesTotal":0}}
{"tagName":"branchPushFragmentProgress","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","complete":0,"count":0,"bytesTransferred":0,"bytesTotal":0}}
{"tagName":"branchPushFragmentEnd","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","fragments":0,"bytesTransferred":0}}
{"tagName":"branchPushRevisionPushBegin","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","remoteRevision":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","localRevision":"27d9a5d1bfea253b3521bc045b1d8f244f5aa7ef2ab22128d846ff6e01fadfc8"}}
{"tagName":"branchPushRevisionPushEnd","data":{"repository":"01a2b373dc3971809c5a657ef9f9a810","branch":"e726318bbc3fd75ac8733a7e030cc35b","oldRemoteRevision":"d20912c5ef8575d24a16c581a2394500149a46b16cf886eeca46f9260bfe57c1","newRemoteRevision":"27d9a5d1bfea253b3521bc045b1d8f244f5aa7ef2ab22128d846ff6e01fadfc8","newRemoteRevisionNumber":6,"message":"","fastForwardMerged":false}}
```

## A rejected command line

```
$ lore --json sync --revision nosuch

error: unexpected argument '--revision' found

  tip: to pass '--revision' as a value, use '-- --revision'

Usage: lore.exe sync [OPTIONS] [revision]

For more information, try '--help'.
(exit code 2)
```
