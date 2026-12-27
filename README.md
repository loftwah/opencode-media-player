# Media Player for OpenCode Rune

In a desktop session, type `/player` or press Cmd+Shift+P and choose **Open media player**. Click a track to play it. Filter by file or folder name. Use **Refresh** after adding files.

**Open MP3** lets you pick an MP3 inside the active workspace, including files missing from the index. For music elsewhere, open its folder as an OpenCode project. The panel asks Rune for up to 1,000 indexed paths and shows the first 100 matches. Switching workspaces resets the player when the panel renders in the new workspace.

Rune handles playback locally. The plugin requests no privileged capabilities. It has pause, resume, stop and replay. There is no seek bar.

## Local installation

Add the absolute path of this checkout to the existing `plugins` array in `~/.config/opencode/opencode.jsonc`. Enable **Media Player** when Rune asks. Remove that entry to uninstall. No build step is required.

For development, run `npm ci`, `npm test` and `npm run typecheck`. Tests simulate the Rune host. For a desktop check, play an MP3, pause, resume, switch tracks and stop. Check that choosing a file outside the workspace leaves the current track alone.
