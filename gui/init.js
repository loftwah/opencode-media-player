const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

module.exports = plugin.defineWindow(ctx => {
  const { Audio, Workspace, Layout, Sessions } = ctx.services
  const changed = ctx.CreateSignal()
  const filter = ctx.CreateEditor("")
  filter.Changed.Connect(() => changed.Fire())
  let directory = null
  let tracks = []
  let message = ""
  let scan = 0
  let playback = 0
  let current = ""
  let state = "Stopped"
  const name = path => path.split("/").pop()

  function stop() {
    ++playback
    Audio.Stop()
    state = "Stopped"
    changed.Fire()
  }

  async function play(path) {
    stop()
    const id = playback
    current = path
    state = "Playing"
    changed.Fire()
    try {
      const ended = await Audio.PlayFileAsync(path)
      if (id !== playback) return
      state = ended ? "Finished" : "Couldn’t play this file. Choose an MP3 in this workspace."
    } catch (error) {
      if (id !== playback) return
      state = "Playback failed. " + String(error)
    }
    changed.Fire()
  }

  function toggle() {
    if (state === "Playing") {
      Audio.Pause()
      state = "Paused"
    } else if (state === "Paused") {
      Audio.Resume()
      state = "Playing"
    } else return void play(current)
    changed.Fire()
  }

  async function choose() {
    const root = directory
    try {
      const files = await Workspace.PickFileAsync({ title: "Choose an MP3 in this workspace", extensions: ["mp3"] })
      if (!files || !files.length || root !== directory) return
      const path = Workspace.Relative(files[0], root)
      if (!path) {
        ctx.services.Toast.Error("Outside this workspace", "Open the folder containing this MP3 as an OpenCode project.")
        return
      }
      if (!path.toLowerCase().endsWith(".mp3")) return
      void play(path)
    } catch (error) {
      ctx.services.Toast.Error("Couldn’t open the file picker", String(error))
    }
  }

  async function refresh() {
    const id = ++scan
    message = "Looking for MP3s…"
    changed.Fire()
    try {
      const paths = await Workspace.SearchFilesAsync(".mp3", { limit: 1000 })
      if (id !== scan) return
      tracks = paths.filter(path => path.toLowerCase().endsWith(".mp3")).sort()
      message = tracks.length ? "" : "No MP3s in the workspace index. Use Open MP3 to choose a file."
    } catch (error) {
      if (id !== scan) return
      message = "Couldn’t list MP3s. " + String(error)
    }
    changed.Fire()
  }

  const button = (text, onPress) => ui.button({ key: text, text, size: "small", onPress })
  const detail = text => ui.text(text, { size: 12, color: "text-weak", wrap: true })

  function render() {
    const query = filter.Text().trim().toLowerCase()
    const matches = tracks.filter(path => path.toLowerCase().includes(query))
    const controls = [button("Open MP3", choose)]
    const active = state === "Playing" || state === "Paused"
    if (current) controls.push(button(active ? (state === "Playing" ? "Pause" : "Resume") : "Replay", toggle))
    if (active) controls.push(button("Stop", stop))
    const rows = matches.slice(0, 100).map(path => ui.box({
      key: "track-" + path, role: "button", label: "Play " + path, help: path,
      selected: current === path, hover: "surface-hover", radius: 6, pad: 8, w: "full",
      onPress: () => void play(path)
    }, [
      ui.col({ w: "full", gap: 2 }, [
        ui.text(name(path), { weight: "medium", noWrap: true, truncate: true }),
        ui.text(path.slice(0, path.lastIndexOf("/") + 1) || ".", { size: 11, color: "text-weak", noWrap: true, truncate: true })
      ])
    ]))
    return ui.col({ w: "full", h: "full", pad: 12, gap: 10 }, [
      ui.col({ w: "full", fill: "bg-weak", radius: 8, pad: 10, gap: 8 }, [
        detail(current ? state : "Ready to play"),
        ui.text(current ? name(current) : "Choose an MP3", { weight: "medium", size: 15, wrap: true }),
        ui.row({ gap: 6, w: "full" }, controls)
      ]),
      ui.row({ w: "full", align: "center" }, [
        ui.text("Workspace MP3s", { weight: "medium", grow: 1 }),
        button("Refresh", refresh)
      ]),
      ui.field({ key: "filter", editor: filter, placeholder: "Filter by file or folder", label: "Filter MP3s", clearable: !!query, w: "full", h: 32 }),
      detail(message || (matches.length > 100 ? "Showing 100 of " + matches.length + " matches" : matches.length === 1 ? "1 match" : matches.length + " matches")),
      ui.col({ key: "tracks", w: "full", grow: 1, minH: 0, scrollY: true }, rows)
    ])
  }

  ctx.AddPanel({
    id: "player", title: "Player", description: "Play MP3s", order: 36,
    render(view, props) {
      if (directory !== props.directory) {
        if (current) {
          stop()
          current = ""
        }
        ++scan
        filter.SetText("")
        directory = props.directory
        tracks = []
        task.defer(refresh)
      }
      return view.Memo("player-" + directory, String(changed.Version()), render)
    }
  })
  ctx.AddCommand({
    id: "open", title: "Open media player", group: "Player", section: "session",
    keywords: "music mp3 audio play", slash: { name: "player" }, requiresSession: true,
    run() {
      const session = Sessions.Routed()
      if (session) Layout.OpenPanel("player", { sessionId: session.id, mode: "select" })
    }
  })
})
