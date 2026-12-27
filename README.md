[![Maestro Media Player for OpenCode Rune](assets/cover.png)](https://maestro.loftwah.com/)

# Maestro Media Player for OpenCode Rune

Rune says “S2 is the one.” Where did it save S2?

Right-click the reply and choose **Find media from this message**. Maestro looks for filenames, take labels and shared words in the active project. Click **S2** to narrow the results, click a file to listen or press **Finder** to select it on disk.

[Download the player](https://github.com/loftwah/opencode-media-player/releases/latest) · [Explore Maestro](https://maestro.loftwah.com/discover) · [Report an issue](https://github.com/loftwah/opencode-media-player/issues)

## Install on macOS

You’ll need OpenCode Desktop with Rune on macOS and Apple’s Command Line Tools for Python 3 and Swift. Run `xcode-select --install` if they’re missing.

1. Download the player ZIP from the [latest release](https://github.com/loftwah/opencode-media-player/releases/latest) and unzip it somewhere permanent. Alternatively, clone this repository.

   ```sh
   git clone https://github.com/loftwah/opencode-media-player.git
   cd opencode-media-player
   pwd
   ```

2. Add the absolute path to the folder containing `package.json` to the `plugins` array in `~/.config/opencode/opencode.jsonc`. Keep your existing entries. Replace the example path below.

   ```jsonc
   {
     "plugins": ["/Users/you/Plugins/opencode-media-player"]
   }
   ```

3. Enable **Maestro Media Player** when Rune asks. If the prompt doesn't appear, restart OpenCode Desktop. In a session, type **`/player`** or press **⌘⇧P** and select **Open media player**.

The desktop plugin runs from source. You don't need Node, a build step or a Maestro account to listen. Remove the folder entry from your config to uninstall.

## Find the take you want

**Library** starts in the current project with all supported media types and subfolders included. It remembers your last folder per project. **Reset** clears filters, includes subfolders and puts the newest files first.

| I want to | How |
| --- | --- |
| Find an export | Type words in any order. Search checks filenames, folders and tags. Press Return to play the first result. Use **Refresh** after a new export. |
| Change folders | Use **Choose folder**, `/mediafolder`, **Up** or **Places**. Click the path to paste a folder or file. **Back to project** returns to the workspace. |
| See just this directory | Click **✓ Subfolders**. Click **This folder only** to include nested folders again. |
| Compare formats | Combine **Audio**, **Video**, **Images** and **MIDI** or pick a specific extension under **Format**. |
| Review a batch | Right-click a file and choose **Edit tags…**. Enter comma-separated labels, then use **Tags** to filter. Tags stay in Rune and leave the files untouched. |
| Find the original | Click **Finder** or right-click a result for **Show in Finder**, **Copy File Path** or **Browse containing folder**. |
| Build a queue | Click **+** or choose multiple files with **Open file**. Clicking a library item starts a queue from the loaded results of its type. Use **Show more** to load another 50. |
| Listen again | Click the heart for **Liked** or open **Recent**. Drag the timeline, jump ten seconds or loop one track or the queue. |
| Stop playback | Press **Stop**, **⌘⇧.** or `/stopmusic`. Closing the Player tab also stops playback. |

## What the message action can find

Rune supplies the selected message’s text. Maestro searches the project recursively and ranks likely matches locally. A short label can refer to several files. Check the filename and folder before choosing one. **Exit matches** returns to the library. The action leaves the original reply alone and never automatically opens a path from chat.

## Playback and privacy

- Rune’s **process** permission grants broad local program access. Review [the plugin](gui/init.js) and [its helpers](gui/bridge.js) before enabling it. Maestro runs fixed local commands to scan folders, play audio, generate previews and invoke Quick Look. It makes no network requests and uploads no media or chat text.
- The folder index lives in memory. It skips hidden entries, symlinks, app bundles, node_modules, venv and Python cache directories. Rune stores paths, tags, favourites, recent items, queues and preferences locally. Use local workspaces. Remote workspaces are untested.
- Project MP3s use Rune audio with embedded JPEG or PNG artwork when available. Frame-based seeking can leave a brief gap. Large or unusual files may use basic playback without seeking. Other audio uses macOS AVAudioPlayer.
- Workspace video uses Rune’s video surface. Images have previews. External video and MIDI use Quick Look. Available decoders vary by Mac. A listed extension doesn’t guarantee playback.
- Developed with OpenCode Desktop 2.6.1 on macOS. The GUI plugin API is experimental.

## Development

Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test` with Node 22 or newer. Tests use a simulated Rune host, synthetic MP3 frame headers and a real Python folder scan in a temporary directory. For a desktop check, open two folders with identically named takes in one project. Play each, check Finder selects the correct file, seek, pause, resume and stop with the panel hidden.

If you [report a problem](https://github.com/loftwah/opencode-media-player/issues), include the Rune version, operating system, file size and steps to reproduce it. Leave private paths and recordings out.

---

Built by [Dean Lofts](https://github.com/loftwah) for [Maestro](https://maestro.loftwah.com/). Explore [App Composer](https://composer.loftwah.com/) or try the [Code Editor for Rune](https://github.com/loftwah/opencode-code-editor). This is an independent plugin for OpenCode Desktop.
