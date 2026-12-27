[![Maestro Music Player for OpenCode Rune](assets/cover.png)](https://maestro.loftwah.com/)

# Maestro Music Player for OpenCode Rune

Two folders. Two files called `preview.mp3`. You know which one sounds right. Right-click the track and choose **Show in Finder**. macOS selects that exact file.

Play the MP3s in your project while you work in OpenCode Desktop. Queue a few takes, loop the one you like and come back to it from **Liked**.

[Download the player](https://github.com/loftwah/opencode-media-player/releases/latest) · [Explore Maestro](https://maestro.loftwah.com/discover) · [Report an issue](https://github.com/loftwah/opencode-media-player/issues)

## Install on macOS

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

3. Enable **Maestro Music Player** when Rune asks. If the prompt doesn't appear, restart OpenCode Desktop. In a session, type **`/player`** or press **⌘⇧P** and select **Open media player**.

The desktop plugin runs from source. You don't need Node, a build step or a Maestro account to listen. Remove the folder entry from your config to uninstall.

## Find the take you want

**Library** uses Rune’s file index for the active workspace and its subfolders. Type part of a filename or folder name to narrow the list. Click a track to play from that point in the results. The queue stays put while you search for something else.

| Control | What it does |
| --- | --- |
| Finder | Selects the file in Finder without starting playback. Also available on the current track. |
| Open MP3 | Picks one or more workspace files, including takes the index missed. Replaces the queue and starts playback. |
| + | Adds a track to the end of the queue. |
| Queue | Plays a queued track, removes other tracks with × or clears the queue. Your files stay on disk. |
| ♡ | Saves the track to Liked. Click again to remove it. |
| Recent | Lists the last 50 distinct tracks you started. |
| Shuffle | Starts a shuffled copy of the current list. |
| Loop | Cycles through off, the whole queue and one track. |
| Stop | Stops music without interrupting the agent. Closing the Player tab also stops playback. |

Use **⌘⇧.** or **`/stopmusic`** when the player is out of sight. The command palette also has **Play or pause music**, **Next music track** and **Show current track in Finder**.

Right-click any track, the current title or the artwork for **Show in Finder** and **Copy File Path**. Both actions leave playback alone.

## Playback and privacy

- The plugin requests no privileged capabilities. It plays local files through Rune. It stores the queue, likes, recent paths and selected track in Rune’s plugin store by workspace. Volume is shared across workspaces.
- The library requests up to 5,000 results from Rune. Use **Refresh** after an export. To play music elsewhere, open the folder as a workspace.
- The player reads MP3 frames to estimate duration and supports embedded JPEG and PNG covers in common ID3 tags. Drag the progress bar or jump ten seconds. Seeking and gain changes restart decoding near the selected frame, so you may hear a brief gap.
- Rune limits binary reads to 32 MiB. Large files and files without a usable frame index fall back to basic playback where supported. In basic mode seeking is unavailable and volume changes apply on the next play.
- Developed for OpenCode Desktop 2.6.1 on macOS. The GUI plugin API is experimental. Other platforms and remote workspaces are unverified.

## Development

Run `npm ci --ignore-scripts`, `npm run typecheck` and `npm test` with Node 22 or newer. Tests use a simulated Rune host and synthetic MP3 frame headers. For a desktop check, open two folders with identically named takes in one project. Play each, check Finder selects the correct file, seek, pause, resume and stop with the panel hidden.

If you [report a problem](https://github.com/loftwah/opencode-media-player/issues), include the Rune version, operating system, file size and steps to reproduce it. Leave private paths and recordings out.

---

Built by [Dean Lofts](https://github.com/loftwah) for [Maestro](https://maestro.loftwah.com/). Explore [App Composer](https://composer.loftwah.com/) or try the [Code Editor for Rune](https://github.com/loftwah/opencode-code-editor). This is an independent plugin for OpenCode Desktop.
