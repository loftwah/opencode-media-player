# Maestro Media Player for OpenCode Rune

The reply says “use S2”. Click **Find media** under it, play the take, then click **Finder** to select the file on disk. If S1 is close, right-click it and choose **Switch at current time**. Press **⌘⇧9** to switch back.

[Download for macOS](https://github.com/loftwah/opencode-media-player/releases/latest) · [Maestro](https://maestro.loftwah.com/) · [App Composer](https://composer.loftwah.com/) · [Release notes](CHANGELOG.md)

![Maestro playing a test MP3 alongside its folder in Rune](assets/player.jpg)

## Install or upgrade

Use OpenCode Desktop with Rune on macOS. The local helpers use Python 3 and Swift from Apple’s Command Line Tools. Run `xcode-select --install` if needed. Optional Homebrew FFmpeg and ffprobe add video thumbnails, embedded tags, artwork and extra decoders. No Node installation or Maestro account is needed to listen.

1. Download the ZIP and SHA256SUMS from the [release](https://github.com/loftwah/opencode-media-player/releases/latest). From the download folder run `shasum -a 256 -c SHA256SUMS`. Unzip the player into a permanent folder. Alternatively, clone `https://github.com/loftwah/opencode-media-player.git`.
2. Add the absolute path of the folder containing `package.json` to `plugins` in `~/.config/opencode/opencode.jsonc`. Keep any existing plugins.

   ```jsonc
   {
     "plugins": ["/Users/you/Plugins/opencode-media-player"]
   }
   ```

3. Review the local source and **process** permission, then enable Maestro Media Player. In a local session, type `/player` or use **⌘⇧P → Open media player**. If the prompt doesn’t appear, restart Desktop when your sessions can be interrupted.

**Upgrading from 1.1** — Stop playback, close the Player tab and replace the installed plugin files with the new folder contents. For a clean Git clone use `git pull --ff-only`. Keep the same path and plugin ID. Rune may ask you to enable the changed code again. Your previous project queues, likes, history, folder settings and tags use the same store keys. Remove the config entry to uninstall.

## Find an export

| Starting point | Try this |
| --- | --- |
| A reply | **Find media** below the reply checks recent steps of the turn. Right-click → **Find media from this message** limits the search to the text supplied by Rune. Common code blocks also have a search action. |
| A new file | **Discover → Today** lists files modified today. **Likely generated files** uses filename and folder clues. A match alone says nothing about who made a file. |
| A specific session | **Generated in this session** requires a local path Rune marks as generated. **Added in this session** uses additions in session diffs. These can be empty, especially for shell exports. Try **Today** or the reply action. |
| Several folders | Use **Choose folder**, paste a path into search and press Return, or click the current folder name. **Places** holds shortcuts, recent folders, pins and **Search project and pinned folders**. Click a parent name or the back and forward arrows to retrace your steps. |
| Several versions | Right-click → **Find related takes** groups matching stems. **File information** shows available properties alongside the playing take. Mark a **Preferred take**, add a note or give it stars. |
| An image or video | Click **Gallery** to see a sheet of thumbnails. Open an image and use **Pin for comparison**, zoom or slideshow. Music can keep playing in the background. |

![Local test video and image in Gallery](assets/gallery.jpg)

**Library** starts with all supported types and nested folders. Click **✓ Subfolders** for just this directory. **Reset** returns to recursive browsing with the newest files first. Browsing and filtering leave playback alone. Filesystem changes update results while the index is running.

### Search and shortcuts

Search checks filenames, paths and tags. Combine words in any order, such as `blue room brass`. Exact paths and filenames take priority over looser matches. Short labels may match several exports. Check the folder before choosing one.

| Query | Result |
| --- | --- |
| `type:audio modified:today` | Audio changed since local midnight |
| `ext:flac tag:master` | FLAC files tagged master |
| `modified:week size:>10mb` | Larger files modified since Monday |
| `duration:>3m bpm:120-140` | Indexed tracks over three minutes with a matching tempo tag |
| `key:Am` | A matching embedded key tag |
| `duplicate:name` or `duplicate:size` | Possible duplicates. Compare them before deciding. |

For duration and embedded tags, turn on **Searches → Index media metadata**. Results fill in while the helper reads local files. BPM and key come from tags. **Searches → Save current search** saves the query, type, format, tag and sort settings. Reopen it in any folder to get a fresh list.

| Shortcut | Action |
| --- | --- |
| `/player` | Open and focus search |
| ↑ / ↓ in search | Select a visible result, then use **Preview**, **Reveal** or Return |
| Return | Play or preview the selected result, or open a pasted path |
| Esc in search | Clear the search |
| `/mediafolder` | Choose a folder |
| ⌘⇧9 | Switch between two compared audio takes |
| ⌘⇧. or `/stopmusic` | Stop playback and cancel pending play requests |

## Listen and organise

<img src="assets/compact.jpg" width="340" alt="Compact Rune panel with the comparison switch below the transport">

- Click an audio result to play from the matching audio collection, including later pages. **Shuffle** favours audio on mixed pages. **+ Queue** adds all results. Use **+** for one item. Right-click for **Play next** or queue moves. You can also drag a queue row. **Undo** restores recent queue edits while the panel stays open.
- **Playlists → Save queue as playlist** stores a named list. Use names like `EP / Shortlist` to group them. Import UTF-8 M3U or M3U8 playlists with local paths. Exported playlists include absolute paths, so check them before sharing.
- Right-click files and choose **Select for batch**, then open **Playlists** for group actions. The same menu collects preferred takes, rated files, categories and most-played tracks.
- Drag the timeline to seek. Use **•••** for speed, jump size, resume position and loop points. Set a start, move ahead, then set an end. During video playback the menu offers a larger view and approximate frame stepping when paused and frame rate is known.
- Closing the Player tab stops playback. Hiding the side panel can leave playback running. The Stop shortcut works with the panel hidden.

## Formats and fallbacks

| Files | In Maestro | If unavailable |
| --- | --- | --- |
| MP3, WAV, FLAC, AAC, M4A including ALAC, AIF/AIFF, CAF | Native macOS audio with seek and speed on compatible files | Quick Look or default app |
| OGG, Opus, WMA | Native first, optional FFmpeg fallback for compatible Ogg or ASF containers up to 96 MiB decoded | Default app for long or unsupported recordings |
| MP4, M4V, MOV, WebM, MKV, AVI, MPG, MPEG | Rune video for supported project files. External files use Quick Look. | Default app |
| PNG, JPEG, HEIC, WebP, GIF, AVIF, BMP, TIFF, SVG | Static previews where macOS can decode the source | Quick Look or Preview for the original, including animation |
| MID, MIDI | Discovery and Quick Look handoff | Open in a MIDI application |

An extension alone cannot guarantee a decoder. Waveforms show measured relative peaks for compatible audio under one hour. Track changes can take a moment. There is no gapless or crossfade mode, live spectrum, EQ, loudness matching, tempo or key estimation. Image zoom uses a scaled preview. Use Preview for pixel inspection.

## Privacy and troubleshooting

**Process** gives a plugin broad local program access. Maestro uses fixed executables for the folder index, decoding, previews and opening selected files. It sends no media or telemetry to an external service. The footer and session collections query the local Rune server. Conversation text supplies search terms only. Selecting a match is a separate action. Original media stays unchanged.

The in-memory folder index skips hidden entries, symlinks, app bundles and common dependency and system folders. Project data and shared settings live in Rune. **Searches** has separate controls for clearing history, cached player data, session paths and project library records. Clearing a project keeps shared tags and pins. Closing the panel discards its index.

| Symptom | Check |
| --- | --- |
| A file is missing | Check **Subfolders**, **Reset**, and the selected folder. Pin external output folders. Use **Refresh** if a filesystem event was missed. Check macOS folder access. |
| A reply finds the wrong take | Try the right-click action, search the exact filename, then verify the folder with **Finder**. |
| Empty metadata or thumbnails | Check `/opt/homebrew/bin` or `/usr/local/bin` for ffprobe and ffmpeg. Indexing is optional. A corrupt file can still appear by name. |
| Playback fails | Try **Quick Look** or **Open or copy → Open in default app**. Check that the file is still there and Command Line Tools are available. |
| Only project MP3s appear | Check the process grant and Python 3. The limited workspace fallback cannot inspect external folders. |

Tested on macOS with OpenCode Desktop 2.6.1. The GUI plugin API is experimental. [How it works](ARCHITECTURE.md) · [Contribute](CONTRIBUTING.md) · [Report a problem](https://github.com/loftwah/opencode-media-player/issues)

Built by [Dean Lofts](https://github.com/loftwah) for [Maestro](https://maestro.loftwah.com/). This is an independent plugin for OpenCode Desktop.
