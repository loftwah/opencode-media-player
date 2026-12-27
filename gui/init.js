const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

const name = (path) => path.split("/").pop()
const title = (path) => name(path).slice(0, -4).split("_").join(" ")
const folder = (path) => path.slice(0, path.lastIndexOf("/") + 1).slice(0, -1) || "Workspace"
const clock = (seconds) => Math.floor(seconds / 60) + ":" + ("0" + Math.floor(seconds % 60)).slice(-2)
const mp3 = (path) =>
  path &&
  path.toLowerCase().endsWith(".mp3") &&
  !path.includes("../") &&
  !path.startsWith("/") &&
  !path.includes(":") &&
  !path.includes("\\")

function mix(paths) {
  const result = paths.slice()
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const swap = result[i]
    result[i] = result[j]
    result[j] = swap
  }
  return result
}

// Each frame carries a fixed number of samples but can have a different bit rate.
function analyse(bytes) {
  const offsets = []
  const big = (p, base) => ((bytes[p] * base + bytes[p + 1]) * base + bytes[p + 2]) * base + bytes[p + 3]
  let at = 0,
    art = null,
    seconds = 0
  if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    at = 10 + big(6, 128)
    if (bytes[3] === 3 || bytes[3] === 4) {
      for (let p = 10; p + 10 <= at && p + 10 < bytes.length;) {
        const n = big(p + 4, bytes[3] === 4 ? 128 : 256)
        const end = p + 10 + n
        if (!n || end > at || end > bytes.length) break
        if (
          bytes[p] === 65 &&
          bytes[p + 1] === 80 &&
          bytes[p + 2] === 73 &&
          bytes[p + 3] === 67 &&
          n < 3000000
        ) {
          for (let j = p + 11; j < Math.min(end - 3, p + 1024); j++) {
            if (
              (bytes[j] === 255 && bytes[j + 1] === 216 && bytes[j + 2] === 255) ||
              (bytes[j] === 137 && bytes[j + 1] === 80 && bytes[j + 2] === 78 && bytes[j + 3] === 71)
            ) {
              art = bytes.slice(j, end)
              break
            }
          }
        }
        p = end
      }
    }
  }
  const rates = [44100, 48000, 32000]
  const high = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
  const low = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  const until = at + 4096
  while (at + 4 <= bytes.length && (offsets.length || at < until)) {
    const b = bytes[at + 1],
      c = bytes[at + 2],
      version = (b >> 3) & 3
    const rate = rates[(c >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4)
    const kbps = (version === 3 ? high : low)[c >> 4]
    if (bytes[at] !== 255 || (b & 230) !== 226 || version === 1 || !rate || !kbps) {
      if (offsets.length) break
      at++
      continue
    }
    const length = Math.floor(((version === 3 ? 144000 : 72000) * kbps) / rate) + ((c >> 1) & 1)
    if (at + length > bytes.length) break
    offsets.push(at)
    seconds = (version === 3 ? 1152 : 576) / rate
    at += length
  }
  if (offsets.length < 2 || bytes.length - at > 65536) return null
  return { offsets, seconds, art, bytes }
}

module.exports = plugin.defineWindow((ctx) => {
  const { Audio, Workspace, Layout, Sessions, Store, System, Toast } = ctx.services
  const changed = ctx.CreateSignal()
  const library = ctx.CreateSignal()
  const volume = Store.Value("volume", 0.75)
  const filter = ctx.CreateEditor("")
  let root = null,
    storage,
    tracks = [],
    queue = [],
    likes = [],
    recent = []
  let tab = "Library",
    index = -1,
    limit = 50,
    scan = 0,
    message = ""
  let repeat = "Off",
    gain = volume.Get(),
    lastGain = gain || 0.75
  let generation = 0,
    media = null,
    cover = null,
    state = "Stopped",
    time = 0,
    duration = 0,
    started = 0
  let fallback = false,
    timer = null
  const current = () => queue[index]
  const active = () => state === "Playing" || state === "Paused" || state === "Loading"
  const redraw = () => {
    library.Fire()
    changed.Fire()
  }
  const save = () => {
    storage.Set({ queue, index, likes, recent })
    redraw()
  }
  filter.Changed.Connect(() => {
    limit = 50
    redraw()
  })

  function halt() {
    ++generation
    if (timer != null) task.cancel(timer)
    timer = null
    Audio.Stop()
  }
  function release() {
    halt()
    if (cover != null) ctx.services.Images.Release(cover)
    cover = null
    media = null
    state = "Stopped"
    time = duration = 0
    fallback = false
  }

  function tick(id) {
    if (id !== generation || state !== "Playing") return
    time = Math.max(0, (System.Now() - started) / 1000)
    if (duration) time = Math.min(time, duration)
    changed.Fire()
    timer = task.delay(0.35, () => tick(id))
  }

  async function sound() {
    const id = generation
    state = "Playing"
    started = System.Now() - time * 1000
    tick(id)
    let ok = false
    try {
      if (media && time > 0) {
        const offset =
          media.offsets[Math.min(media.offsets.length - 1, Math.floor(time / media.seconds))]
        ok = await Audio.PlayBytesAsync(media.bytes.slice(offset), "audio/mpeg", { volume: gain })
      } else ok = await Audio.PlayFileAsync(current(), { volume: gain })
    } catch {
      ok = false
    }
    if (id !== generation) return
    if (ok && repeat === "One") return start(index)
    if (ok && (index + 1 < queue.length || repeat === "All")) return start((index + 1) % queue.length)
    release()
    state = ok ? "Finished" : "Can’t play this file"
    redraw()
  }

  async function start(i) {
    if (i < 0 || i >= queue.length || !mp3(queue[i])) return
    release()
    index = i
    const path = current(),
      id = generation
    recent = [path, ...recent.filter((p) => p !== path)].slice(0, 50)
    state = "Loading"
    save()
    try {
      const bytes = await Workspace.ReadBytesAsync(path)
      if (id !== generation) return
      if (bytes) media = analyse(bytes)
      if (media) {
        duration = media.offsets.length * media.seconds
        if (media.art) cover = ctx.services.Images.FromEncoded(media.art)
      }
    } catch {
      /* Rune can still play files outside the binary reader's size limit. */
    }
    if (id !== generation) return
    fallback = !media
    void sound()
  }

  function toggle() {
    if (!active()) return start(index)
    if (state === "Playing") {
      if (media) halt()
      else {
        Audio.Pause()
        if (timer != null) task.cancel(timer)
        timer = null
      }
      state = "Paused"
    } else if (state === "Paused") {
      if (media) void sound()
      else {
        started = System.Now() - time * 1000
        Audio.Resume()
        state = "Playing"
        tick(generation)
      }
    }
    changed.Fire()
  }

  function seek(seconds) {
    if (!media) return
    halt()
    time = Math.max(0, Math.min(seconds, duration - 0.15))
    if (state === "Playing") void sound()
    changed.Fire()
  }

  function setGain(value) {
    gain = Math.max(0, Math.min(1, value))
    if (gain) lastGain = gain
    if (state === "Playing" && media) seek(time)
    volume.Set(gain)
    changed.Fire()
  }

  function replace(paths, at) {
    if (!paths.length) return
    queue = paths.slice()
    start(at)
  }

  function add(path) {
    queue = [...queue, path]
    if (index < 0) index = 0
    save()
  }

  function remove(i) {
    if (i === index) return
    queue = queue.filter((_, n) => n !== i)
    if (i < index) index--
    save()
  }

  function like(path) {
    likes = likes.includes(path) ? likes.filter((p) => p !== path) : [path, ...likes]
    save()
  }

  async function choose() {
    const before = root
    try {
      const files = await Workspace.PickFileAsync({
        title: "Choose workspace MP3s",
        extensions: ["mp3"],
        multiple: true,
      })
      if (!files || !files.length || root !== before) return
      const paths = files.map((file) => Workspace.Relative(file, root))
      if (!paths.every(mp3))
        return Toast.Error(
          "Choose workspace MP3s",
          "Open the folder containing your music as an OpenCode project.",
        )
      replace(paths, 0)
    } catch (error) {
      Toast.Error("Couldn’t open files", String(error))
    }
  }

  async function refresh() {
    const id = ++scan
    message = "Finding MP3s…"
    redraw()
    try {
      const paths = await Workspace.SearchFilesAsync(".mp3", { limit: 5000 })
      if (id !== scan) return
      tracks = paths.filter(mp3).sort()
      message = paths.length >= 5000 ? "Index limited to 5,000 results" : ""
    } catch (error) {
      if (id !== scan) return
      message = "Search failed. Try Refresh."
    }
    redraw()
  }

  function stop() {
    release()
    redraw()
  }
  function previous() {
    if (time > 3 || index === 0) {
      if (duration) seek(0)
      else start(index)
    } else start(index - 1)
  }
  function next() {
    if (index + 1 < queue.length) start(index + 1)
    else if (repeat === "All") start(0)
    else stop()
  }

  const orange = "#ff672b"
  const ink = "#141519"
  const soft = "#b8bcc6"
  const white = "#ffffff"
  function reveal(path) {
    if (mp3(path)) System.Reveal(root + "/" + path)
  }
  function trackMenu(path) {
    if (!mp3(path)) return undefined
    const directory = root
    return async ({ x = 0, y = 0 }) => {
      const action = await ctx.services.Menu.OpenAsync({
        x,
        y,
        label: name(path),
        items: [
          { id: "reveal", title: "Show in Finder" },
          { id: "copy", title: "Copy File Path" },
        ],
      })
      if (directory !== root) return
      if (action === "reveal") reveal(path)
      if (action === "copy") System.CopyText(directory + "/" + path)
    }
  }
  /** @param {Color} color @param {FontWeight} weight */
  const line = (text, size = 12, color = "text-weak", weight = "regular") =>
    ui.text(text, { size, color, weight, noWrap: true, truncate: true, minW: 0 })
  /** @param {ButtonVariant} variant */
  const button = (text, onPress, variant = "ghost") =>
    ui.button({ text, key: text, onPress, size: "small", variant })
  const control = (label, text, fn, primary = false, width = 36) =>
    ui.box(
      {
        key: label,
        label,
        help: label,
        role: "button",
        onPress: fn,
        w: width,
        h: primary ? 44 : 34,
        center: true,
        radius: 24,
        fill: primary ? orange : "#282b32",
        hover: primary ? "#ff884d" : "#40444c",
      },
      [line(text, primary ? 18 : 14, primary ? ink : white, "medium")],
    )

  function disc(path, size) {
    /** @type {Color[]} */
    const colors = [orange, "#9ee5ff", "#ffd563", "#eab5ff", "#8ae5bc"]
    let hash = 0
    for (let i = 0; i < path.length; i++) hash = (hash * 31 + path.charCodeAt(i)) % 65521
    const color = colors[hash % colors.length]
    let node = ui.box({ w: 4, h: 4, radius: 2, fill: ink }, [])
    for (const [ratio, fill] of [
      [0.32, color],
      [0.42, ink],
      [0.46, "#383941"],
      [0.6, ink],
      [0.64, "#33343b"],
      [0.81, ink],
      [0.85, "#45454e"],
      [0.91, ink],
    ]) {
      const d = Math.round(size * Number(ratio))
      node = ui.box({ w: d, h: d, radius: d / 2, fill: /** @type {Color} */ (fill), center: true }, [
        node,
      ])
    }
    return ui.box({ w: size, h: size, radius: 7, fill: color, center: true }, [node])
  }

  function slider(label, fraction, change) {
    const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)))
    return ui.box(
      {
        key: label,
        label,
        help: label,
        grow: 1,
        minW: 30,
        h: 22,
        justify: "center",
        onDrag: (e) => {
          if (e.phase === "up" && typeof e.fx === "number") change(e.fx)
        },
      },
      [
        ui.box({ w: "full", h: 5, radius: 3, fill: "#494b54" }, [
          ui.box({ w: `${pct}%`, h: 5, radius: 3, fill: orange }, []),
        ]),
      ],
    )
  }

  function deck(width, artSize) {
    const path = current()
    const playing = state === "Playing"
    const narrow = width < 350
    const size = artSize || (narrow ? 52 : 74)
    const artwork =
      cover != null
        ? ui.image({ image: cover, w: size, h: size, radius: 7, fit: "cover" })
        : disc(path || "", size)
    const sections = [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        line(narrow ? "MAESTRO" : "MAESTRO   /   MUSIC", 11, orange, "medium"),
        ...(path ? [control("Show in Finder", "Finder", () => reveal(path), false, 65)] : []),
        control("Stop music", "■  Stop", stop, false, 76),
      ]),
      ...(artSize
        ? [
            ui.frame({ key: "cover", onContextMenu: trackMenu(path), w: "full", center: true, py: 6 }, [
              artwork,
            ]),
          ]
        : []),
      ui.frame(
        {
          key: "now-playing",
          direction: "row",
          onContextMenu: trackMenu(path),
          gap: 12,
          align: "center",
          w: "full",
        },
        [
          ...(!artSize ? [artwork] : []),
          ui.col({ grow: 1, minW: 0, gap: 4 }, [
            line(path ? state + "   ·   " + (index + 1) + " / " + queue.length : "Ready", 11, soft),
            line(path ? title(path) : "Choose a track", narrow ? 15 : 18, white, "medium"),
            line(path ? folder(path) : name(root), 12, soft),
          ]),
          ...(path
            ? [
                control(
                  likes.includes(path) ? "Unfavourite" : "Favourite",
                  likes.includes(path) ? "♥" : "♡",
                  () => like(path),
                ),
              ]
            : []),
        ],
      ),
      ui.row({ w: "full", align: "center", gap: 9 }, [
        line(clock(time), 11, soft),
        ...(duration
          ? [slider("Seek", time / duration, (f) => seek(f * duration))]
          : [ui.box({ grow: 1, h: 4, radius: 2, fill: "#41434a" }, [])]),
        line(duration ? clock(duration) : "–:––", 11, soft),
      ]),
      ui.row({ w: "full", justify: "center", gap: narrow ? 5 : 10, align: "center" }, [
        control("Previous track", "|◀", previous),
        control("Back 10 seconds", "−10", () => seek(time - 10)),
        control(
          playing ? "Pause" : state === "Paused" ? "Resume" : "Play",
          playing ? "Ⅱ" : "▶",
          () => {
            if (path) toggle()
            else if (matches().length) replace(matches(), 0)
            else void choose()
          },
          true,
          46,
        ),
        control("Forward 10 seconds", "+10", () => seek(time + 10)),
        control("Next track", "▶|", next),
      ]),
      ui.row({ w: "full", align: "center", gap: 8 }, [
        control(
          gain ? "Mute" : "Unmute",
          gain ? "Vol" : "Off",
          () => setGain(gain ? 0 : lastGain),
          false,
          44,
        ),
        slider("Volume", gain, setGain),
        line(Math.round(gain * 100) + "%", 11, soft),
        control(
          "Repeat " + repeat,
          "Loop " + repeat,
          () => {
            repeat = repeat === "Off" ? "All" : repeat === "All" ? "One" : "Off"
            changed.Fire()
          },
          false,
          88,
        ),
      ]),
    ]
    if (fallback) sections.push(line("Basic playback · Volume applies on next play", 11, soft))
    if (queue[index + 1] && !narrow)
      sections.push(
        line(
          "Next   /   " + title(queue[index + 1]) + "  ·  " + name(folder(queue[index + 1])),
          11,
          soft,
        ),
      )
    return ui.col({ fill: ink, w: "full", radius: 14, pad: 12, gap: 7 }, sections)
  }

  function matches() {
    const q = filter.Text().trim().toLowerCase()
    if (tab === "Queue") return queue
    const source = tab === "Liked" ? likes : tab === "Recent" ? recent : tracks
    return source.filter((p) => p.toLowerCase().includes(q))
  }
  function browse() {
    const paths = matches()
    const queued = tab === "Queue"
    const rows = paths.slice(0, limit).map((path, i) => {
      const selected = queued ? index === i : current() === path
      const label = "Play " + path
      return ui.frame(
        {
          direction: "row",
          onContextMenu: trackMenu(path),
          key: "row-" + i + path,
          w: "full",
          align: "center",
          gap: 4,
          px: 5,
          py: 3,
          radius: 7,
          fill: selected ? "accent-subtle" : "bg-base",
        },
        [
          ui.row(
            {
              role: "button",
              label,
              help: path,
              hover: "surface-hover",
              grow: 1,
              minW: 0,
              align: "center",
              gap: 9,
              py: 5,
              radius: 5,
              onPress: () => (queued ? start(i) : replace(paths, i)),
            },
            [
              ui.box({ w: 25, center: true }, [
                line(selected ? "▶" : String(i + 1), 11, selected ? "text-interactive" : "text-weak"),
              ]),
              ui.col({ grow: 1, minW: 0, gap: 3 }, [
                line(title(path), 13, "text-strong", "medium"),
                line(folder(path), 11, selected ? "text-base" : "text-weak"),
              ]),
            ],
          ),
          ui.box(
            {
              key: "reveal",
              role: "button",
              label: "Show in Finder " + path,
              help: "Show in Finder",
              onPress: () => reveal(path),
              pad: 6,
              hover: "surface-hover",
              radius: 5,
            },
            [line("Finder", 11, "text-interactive")],
          ),
          button(likes.includes(path) ? "♥" : "♡", () => like(path)),
          ...(queued
            ? selected
              ? []
              : [button("×", () => remove(i))]
            : [button("+", () => add(path))]),
        ],
      )
    })
    if (paths.length > limit)
      rows.push(
        button("Show more", () => {
          limit += 50
          redraw()
        }),
      )
    if (!paths.length)
      rows.push(
        line(
          queued
            ? "Use + to add a track."
            : tab === "Liked"
              ? "Tap a heart to save a track."
              : tab === "Recent"
                ? "Tracks you play appear here."
                : "No matches. Try Open MP3.",
          12,
        ),
      )
    const tabs = ["Library", "Queue", "Liked", "Recent"].map((t) =>
      button(
        t,
        () => {
          tab = t
          limit = 50
          filter.SetText("")
          redraw()
        },
        tab === t ? "contrast" : "ghost",
      ),
    )
    return ui.col({ w: "full", minH: 0, grow: 1, gap: 6 }, [
      ui.row({ gap: 2, w: "full", wrap: true }, tabs),
      ...(!queued
        ? [
            ui.field({
              key: "filter",
              editor: filter,
              placeholder: "Search files and folders",
              label: "Search music",
              clearable: true,
              w: "full",
              h: 32,
            }),
          ]
        : []),
      ui.row({ align: "center", w: "full", wrap: true, gap: 3 }, [
        line(paths.length + (paths.length === 1 ? " track" : " tracks")),
        ...(paths.length ? [button("Shuffle", () => replace(mix(paths), 0))] : []),
        ...(queued
          ? [
              button("Clear", () => {
                stop()
                queue = []
                index = -1
                save()
              }),
            ]
          : [button("Open MP3", choose), button("Refresh", refresh)]),
      ]),
      ...(message && tab === "Library" ? [line(message)] : []),
      ui.col({ key: "tracks-" + tab + filter.Text(), w: "full", grow: 1, minH: 0, scrollY: true }, rows),
    ])
  }

  ctx.AddPanel({
    id: "player",
    title: "Player",
    description: "Maestro Music Player",
    order: 36,
    onClose: stop,
    render(view, props) {
      if (root !== props.directory) {
        release()
        ++scan
        root = props.directory
        storage = Store.Value("music-" + root, { queue: [], index: -1, likes: [], recent: [] })
        const data = storage.Get()
        queue = data.queue.filter(mp3)
        index = queue.length ? Math.max(0, Math.min(data.index, queue.length - 1)) : -1
        likes = data.likes.filter(mp3)
        recent = data.recent.filter(mp3)
        tracks = []
        tab = "Library"
        limit = 50
        filter.SetText("")
        task.defer(refresh)
      }
      const width = props.width || 360
      const wide = width >= 720 && props.height >= 520
      const deckWidth = wide ? Math.min(392, Math.floor(width * 0.46)) : width
      const size = wide ? Math.min(deckWidth - 32, Math.floor(props.height - 344)) : 0
      const player = view.Memo(
        "deck",
        root + ":" + changed.Version() + ":" + deckWidth + ":" + size,
        () => deck(deckWidth, size),
      )
      const list = ui.col({ grow: 1, minW: 0, minH: 0, gap: 8 }, [
        ui.row({ gap: 6, w: "full" }, [
          line("Workspace", 11),
          line(name(root), 11, "text-strong", "medium"),
        ]),
        view.Memo("music", root + ":" + library.Version(), browse),
      ])
      if (wide)
        return ui.row({ w: "full", h: "full", pad: 12, gap: 16, align: "start" }, [
          ui.col({ w: deckWidth, h: "full", scrollY: true }, [player]),
          ui.col({ grow: 1, minW: 0, h: "full" }, [list]),
        ])
      return ui.col({ w: "full", h: "full", pad: 9, gap: 9 }, [player, list])
    },
  })
  ctx.AddCommand({
    id: "open",
    title: "Open media player",
    group: "Player",
    section: "session",
    keywords: "maestro music mp3 audio play",
    slash: { name: "player" },
    requiresSession: true,
    run() {
      const session = Sessions.Routed()
      if (session) Layout.OpenPanel("player", { sessionId: session.id, mode: "select" })
    },
  })
  ctx.AddCommand({
    id: "stop",
    title: "Stop music",
    group: "Player",
    bind: "mod+shift+.",
    editable: true,
    slash: { name: "stopmusic" },
    run: stop,
  })
  ctx.AddCommand({ id: "toggle", title: "Play or pause music", group: "Player", run: toggle })
  ctx.AddCommand({
    id: "reveal",
    title: "Show current track in Finder",
    group: "Player",
    run: () => reveal(current()),
  })
  ctx.AddCommand({ id: "next", title: "Next music track", group: "Player", run: next })
})
