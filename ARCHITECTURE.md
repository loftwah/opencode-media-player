# Inside the player

Rune loads `gui/plugin.toml` and invokes the window plugin in [init.js](gui/init.js). The host supplies the panel, menu, footer, editors, file pickers, storage, process handles, Quick Look handoff through a fixed helper and workspace video. There is no server to deploy.

## From a reply to a file

The message menu supplies plain text. The footer supplies identifiers. On a click the plugin requests up to 40 recent messages from the routed local session, bounds the turn at user messages and falls back to a single message for older replies. It extracts text, file names and completed tool content, ignoring reasoning. It never uses a chat path as a command or a scan root. Matches are restricted to the active project and pinned roots.

The optional session asset endpoint can be unavailable. Only local assets with a generated source and a path qualify as generated. Session diff events and the latest turn’s diff supply additions. These are partial histories of paths, so a file may have changed since it was reported. The plugin does not infer session ownership from timestamps. Likely collections are filename rules. Session and project stores are separate.

## Folder worker

[indexer.js](gui/indexer.js) contains Python source passed to isolated Python 3 over fixed arguments. One worker owns the current root set. It scans in batches, records relative paths for the primary root, observes macOS FSEvents and rechecks affected directories. If events are unavailable it rotates through folder batches. A folder or depth change replaces the worker. Search changes reuse it.

Each query carries a sequence number. The UI rejects stale results and receives 50 rows per page. Text rows use Rune’s virtual list. The thumbnail view renders small sheets directly because [Rune 2.6.1 rejects images inside virtual rows](https://github.com/anomalyco/opencode/issues/76578). A separate cancellable request streams complete result paths for queues. Large queue operations still copy paths into Rune storage.

The result cache holds at most 16 searches or 250,000 row references. Index changes, local dates and metadata progress invalidate it. Metadata probes run sequentially when enabled. Closing the player discards the worker. There is no persistent on-disk index.

## Transport and library

[bridge.js](gui/bridge.js) supplies Swift playback and local media inspection. One AVAudioPlayer handles a track. Commands update its time, rate, gain and loop without restarting it. Each playback generation owns its callbacks. Stop cancels pending starts, closes Quick Look, releases video, kills the native player and stops Rune audio. Compatibility playback uses the workspace audio API when the process service is absent. AVAudioFile and Accelerate measure 80 peak windows, cached by path and file version. Image jobs use three workers at most.

[collections.js](gui/collections.js) stores reviews, play counts and playlists by project. The original queue, likes and recent items retain the 1.1 store key. Tags use absolute paths. M3U import reads up to 4 MiB and skips URL entries and unavailable files. Export uses Rune’s Save As dialog.

## Measurements

On an Apple M4 Pro with 48 GB RAM and macOS 26.6.2, a scan of 72,128 real files took 1.125 s including startup. A separate 1.1 run on the changing folder saw 72,129 files in 0.746 s. The new initial scan cost more. A three-word query took 26.6 ms on first search and about 0.1 ms on repeat versus a 1.1 median of 23.9 ms. A typo found two results in 45.8 ms where 1.1 found none.

A separate 100,000-file fixture used empty MP3 paths on disk. It took 0.927 s to index. First queries took 31.1–88.7 ms and repeated queries took at most 0.8 ms in that run. These measure worker JSON round trips without metadata indexing, the 45 ms input delay or GUI drawing. They do not measure decoding, scrolling or loading a 100,000-item queue.
