const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const bridge = require("./bridge.js")

const name = (path) => path.split("/").pop()
const title = (path) => name(path).slice(0, name(path).lastIndexOf(".")).split("_").join(" ")
const folder = (path) => path.slice(0, path.lastIndexOf("/") + 1).slice(0, -1) || "Workspace"
const clock = (seconds) => Math.floor(seconds / 60) + ":" + ("0" + Math.floor(seconds % 60)).slice(-2)
const mp3 = (path) =>
  path &&
  path.toLowerCase().endsWith(".mp3") &&
  !path.includes("../") &&
  !path.startsWith("/") &&
  !path.includes(":") &&
  !path.includes("\\")

const formats = {}
const groups = {
  Audio: "mp3 wav flac m4a aac ogg opus aif aiff caf alac wma",
  Video: "mp4 m4v mov webm mkv avi mpg mpeg",
  Images: "png jpg jpeg webp gif avif heic bmp tif tiff svg",
  MIDI: "mid midi",
}
for (const kind of Object.keys(groups)) for (const ext of groups[kind].split(" ")) formats[ext] = kind
const extension = (path) => name(path).split(".").pop().toLowerCase()
const kindOf = (path) => formats[extension(path)]
const safe = (path) =>
  typeof path === "string" &&
  !!path &&
  !path.includes("\0") &&
  !path.split("/").includes("..") &&
  !path.includes("://")
const supported = (path) => safe(path) && typeof kindOf(path) === "string"
const clean = (s) =>
  s
    .trim()
    .replace(/^["']|["']$/g, "")
    .split("\\ ")
    .join(" ")
const friendlySize = (size) =>
  size > 1048576 ? (size / 1048576).toFixed(1) + " MB" : Math.ceil(size / 1024) + " KB"

// Treat a message as search hints only. Never execute, open or follow a path from chat.
function messageHints(text) {
  const raw = text.slice(0, 24000).toLowerCase()
  const words = raw.match(/[a-z0-9]+/g) || []
  const takes = [...new Set(words.filter((w) => /^[a-z]\d{1,3}$/.test(w)))].slice(0, 24)
  const names = [
    ...new Set((raw.match(/[^\/\s\u0060"'<>()[\]|]+\.[a-z0-9]{2,5}\b/g) || []).filter(supported)),
  ].slice(0, 30)
  const stop =
    "this that with from were have your here they their into what where then these those been there just file files audio video image media".split(
      " ",
    )
  return {
    takes,
    names,
    words: [...new Set(words.filter((w) => w.length >= 4 && !stop.includes(w)))].slice(0, 180),
  }
}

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
  const prefs = Store.Value("media-browser-v2", {
    recent: [],
    depth: true,
    types: [],
    order: "Newest",
    ext: "",
  })
  const locations = Store.Value("media-locations", {})
  const labels = Store.Value("media-labels", {})
  let options = prefs.Get(),
    directory = "",
    worker = null,
    details = new Map(),
    total = 0,
    counts = {},
    label = "",
    partial = [],
    queryTimer = null,
    pathRequest = 0
  let hints = null,
    look = null,
    playAfter = -1,
    resolved = -1
  let native = null,
    preview = "",
    video = null,
    opened = false,
    scanning = false
  const absolute = (p) => (p.startsWith("/") ? p : root + "/" + p)
  const localPath = (p) => (p.startsWith(root + "/") ? p.slice(root.length + 1) : p)
  const tagsFor = (p) => labels.Get()[absolute(p)] || []
  const touch = (update) => {
    options = { ...options, ...update }
    prefs.Set(options)
  }
  const remember = (dir) => {
    const recent = [dir, ...options.recent.filter((p) => p !== dir)].slice(0, 12)
    touch({ recent })
    locations.Set({ ...locations.Get(), [root]: dir })
  }
  function changeFolder(dir) {
    if (!safe(dir) || !dir.startsWith("/")) return
    directory = dir
    remember(dir)
    resetView()
    refresh()
  }
  function resetView() {
    hints = null
    tab = "Library"
    limit = 50
    label = ""
    filter.SetText("")
    redraw()
  }
  async function pickFolder() {
    const before = root
    const dir = await Workspace.PickDirectoryAsync({ title: "Choose a media folder" })
    if (dir && before === root) changeFolder(dir)
  }
  function goUp() {
    changeFolder(directory.slice(0, directory.lastIndexOf("/")) || "/")
  }
  async function menu(anchorKey, items) {
    return ctx.services.Menu.OpenAsync({ anchorKey, items, align: "start" })
  }
  async function places() {
    const entries = [
      root,
      "~/Music",
      "~/Downloads",
      "~/Desktop",
      "~/Movies",
      "~/Pictures",
      ...options.recent.filter((p) => p !== root),
    ]
    const id = await menu(
      "Places",
      entries.map((p, i) => ({ id: "d" + i, title: i === 0 ? "Project · " + p : p })),
    )
    if (!id) return
    const dir = entries[Number(id.slice(1))]
    if (dir.startsWith("~/") && worker)
      worker.Write(JSON.stringify({ path: dir, id: ++pathRequest }) + "\n")
    else changeFolder(dir)
  }
  async function tagFile(path) {
    const target = absolute(path)
    const result = await ctx.services.Dialog.PromptAsync({
      title: "Tags for " + name(path),
      body: "Separate tags with commas. Leave blank to remove them.",
      initial: tagsFor(path).join(", "),
      placeholder: "master, review, drums",
    })
    if (typeof result !== "string") return
    const tags = []
    for (const t of result.split(",")) {
      const word = t.trim().toLowerCase()
      if (word && !tags.includes(word)) tags.push(word)
    }
    const all = { ...labels.Get() }
    if (tags.length) all[target] = tags
    else delete all[target]
    labels.Set(all)
    if (label && !availableTags().includes(label)) label = ""
    search()
  }
  function availableTags() {
    const all = labels.Get(),
      list = []
    for (const p of Object.keys(all)) for (const t of all[p]) if (!list.includes(t)) list.push(t)
    return list.sort()
  }
  async function tagFilter() {
    const values = availableTags()
    if (!values.length) return Toast.Error("No tags yet", "Right-click a file and choose Edit tags.")
    const id = await menu("Tags", [
      { id: "all", title: "All tags" },
      ...values.map((v, i) => ({ id: "t" + i, title: v })),
    ])
    if (id) {
      label = id === "all" ? "" : values[Number(id.slice(1))]
      limit = 50
      search()
    }
  }
  function typeFilter(kind) {
    let types =
      kind === "All"
        ? []
        : options.types.includes(kind)
          ? options.types.filter((t) => t !== kind)
          : [...options.types, kind]
    if (types.length === Object.keys(groups).length) types = []
    touch({ types, ext: "" })
    limit = 50
    search()
  }
  async function formatFilter() {
    const list = Object.keys(formats)
      .filter((ext) => !options.types.length || options.types.includes(formats[ext]))
      .sort()
    const id = await menu("Format", [
      { id: "any", title: "All formats" },
      ...list.map((ext) => ({ id: ext, title: ext.toUpperCase() })),
    ])
    if (id) {
      touch({ ext: id === "any" ? "" : id })
      limit = 50
      search()
    }
  }
  async function sortBy() {
    const order = await menu(
      "Sort",
      ["Newest", "Name", "Folder", "Largest"].map((t) => ({ id: t, title: t })),
    )
    if (order) {
      touch({ order })
      limit = 50
      search()
    }
  }
  function search() {
    if (queryTimer != null) {
      task.cancel(queryTimer)
      queryTimer = null
    }
    if (worker && tab === "Library") {
      const prefix = directory === "/" ? "/" : directory + "/"
      const tags = {},
        all = labels.Get()
      for (const p of Object.keys(all)) if (p.startsWith(prefix)) tags[p.slice(prefix.length)] = all[p]
      ++scan
      partial = []
      const text = filter.Text().trim()
      worker.Write(
        JSON.stringify({
          id: scan,
          text,
          hints,
          types: options.types,
          ext: options.ext,
          label,
          tags,
          order: options.order,
          limit,
        }) + "\n",
      )
    }
    redraw()
  }
  function handlePacket(text) {
    if (!text.trim()) return
    let packet
    try {
      packet = JSON.parse(text)
    } catch {
      message = "Couldn’t read this result. Try a smaller folder."
      redraw()
      return
    }
    if (packet.ready) {
      search()
      return
    }
    if (packet.path) {
      if (packet.id !== pathRequest) return
      const [p, dir, file] = packet.path
      if (dir) changeFolder(p)
      else if (file && supported(p)) replace([localPath(p)], 0)
      else Toast.Error("File or folder unavailable", p)
      return
    }
    if (packet.id !== scan) return
    if (packet.items) {
      for (const item of packet.items) partial.push(item)
      return
    }
    const prefix = directory === "/" ? "/" : directory + "/"
    tracks = []
    details = new Map()
    for (const [rel, date, size] of partial) {
      const path = localPath(prefix + rel)
      if (supported(path)) {
        tracks.push(path)
        details.set(path, date + "  ·  " + friendlySize(size))
      }
    }
    partial = []
    total = packet.total
    if (packet.done) resolved = scan
    if (packet.done && playAfter === scan && tab === "Library") {
      playAfter = -1
      if (tracks.length) select(tracks, 0)
    }
    counts = packet.counts
    scanning = !packet.done
    message = packet.errors ? packet.errors + " folders or files inaccessible" : ""
    redraw()
  }
  async function submit() {
    const input = clean(filter.Text())
    if (worker && (input.startsWith("/") || input.startsWith("~/") || input.startsWith("file:///"))) {
      worker.Write(JSON.stringify({ path: input, id: ++pathRequest }) + "\n")
      return
    }
    if (queryTimer != null) search()
    if (worker && tab === "Library" && resolved !== scan) {
      playAfter = scan
      return
    }
    const paths = matches()
    if (paths.length) select(paths, 0)
  }
  function disposeSearch() {
    ++scan
    ++pathRequest
    if (queryTimer != null) {
      task.cancel(queryTimer)
      queryTimer = null
    }
    const old = worker
    worker = null
    if (old) old.Kill()
  }
  async function refresh() {
    disposeSearch()
    total = 0
    tracks = []
    details = new Map()
    counts = {}
    message = ""
    scanning = true
    if (ctx.services.Process && directory.startsWith("/")) {
      try {
        const proc = ctx.services.Process.Spawn({
          program: "/usr/bin/python3",
          args: ["-I", "-u", "-c", bridge.indexer, JSON.stringify([directory, options.depth, formats])],
          keepStdin: true,
        })
        worker = proc
        proc.Output.Connect((stream, text) => {
          if (proc === worker && stream === "stdout")
            for (const line of text.split("\n")) handlePacket(line)
        })
        proc.Exited.Connect(() => {
          if (proc !== worker) return
          worker = null
          void workspaceSearch()
        })
        redraw()
        return
      } catch {
        worker = null
      }
    }
    await workspaceSearch()
  }
  async function workspaceSearch() {
    const id = ++scan
    try {
      const paths = await Workspace.SearchFilesAsync(".mp3", { limit: 5000 })
      if (id !== scan) return
      tracks = paths.filter(mp3).sort()
      total = tracks.length
      message = "Local helper unavailable. Showing workspace MP3s."
    } catch {
      if (id === scan) message = "Search failed. Use Open file."
    }
    if (id === scan) {
      scanning = false
      redraw()
    }
  }
  function select(paths, i) {
    if (tab === "Queue") return start(i)
    if (kindOf(paths[i]) === "Images" && active()) return quick(paths[i])
    const kind = kindOf(paths[i])
    const list = paths.filter((p) => kindOf(p) === kind)
    replace(list, list.indexOf(paths[i]))
  }
  async function choose() {
    const before = root
    const files = await Workspace.PickFileAsync({
      title: "Open media",
      multiple: true,
      extensions: Object.keys(formats),
    })
    if (!files || !files.length || before !== root) return
    const paths = files.map(localPath)
    if (!paths.every(supported))
      return Toast.Error("Choose media files", "Select audio, video, images or MIDI.")
    replace(paths, 0)
  }
  function header() {
    const path = directory || root
    return ui.col({ w: "full", gap: 6 }, [
      ui.row({ w: "full", align: "center", gap: 4, wrap: true }, [
        button("Choose folder", pickFolder, "primary"),
        button("Open file", choose, "outline"),
        button("Places", places),
        button("Up", goUp),
        button("Refresh", () => {
          tab = "Library"
          refresh()
        }),
      ]),
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.box(
          {
            grow: 1,
            minW: 0,
            role: "button",
            label: "Change folder path",
            help: path,
            onPress: async () => {
              const p = await ctx.services.Dialog.PromptAsync({
                title: "Go to folder or file",
                initial: path,
              })
              if (p) {
                filter.SetText(p)
                await submit()
              }
            },
          },
          [line(path, 12, "text-interactive", "medium")],
        ),
        button(directory === root ? "Project root" : "Back to project", () => changeFolder(root)),
      ]),
      ...(hints
        ? [
            ui.row({ align: "center", gap: 5, wrap: true }, [
              line(
                hints.names.length || hints.takes.length
                  ? "Possible message matches"
                  : "Possible matches by shared words",
              ),
              ...hints.takes.slice(0, 6).map((t) =>
                button(t.toUpperCase(), () => {
                  filter.SetText(t)
                  search()
                }),
              ),
              button("Exit matches", () => {
                resetView()
                search()
              }),
            ]),
          ]
        : []),
      ui.field({
        key: "filter",
        editor: filter,
        placeholder: "Find media or paste a path and press Return",
        label: "Find media",
        clearable: filter.Text() !== "",
        w: "full",
        h: 34,
        onSubmit: () => void submit(),
      }),
      ui.row({ w: "full", gap: 3, align: "center", wrap: true }, [
        ...["All", ...Object.keys(groups)].map((t) =>
          button(
            t,
            () => typeFilter(t),
            (t === "All" ? !options.types.length : options.types.includes(t)) ? "contrast" : "ghost",
          ),
        ),
        button(
          options.depth ? "✓ Subfolders" : "This folder only",
          () => {
            touch({ depth: !options.depth })
            tab = "Library"
            refresh()
          },
          "outline",
        ),
      ]),
      ui.row({ w: "full", gap: 3, align: "center", wrap: true }, [
        button("Format", formatFilter, options.ext ? "contrast" : "ghost"),
        ...(options.ext ? [line(options.ext.toUpperCase())] : []),
        button("Tags", tagFilter, label ? "contrast" : "ghost"),
        ...(label ? [line("#" + label)] : []),
        button("Sort", sortBy),
        line(options.order),
        button("Reset", () => {
          touch({ types: [], ext: "", depth: true, order: "Newest" })
          resetView()
          refresh()
        }),
      ]),
    ])
  }
  function closeMedia() {
    if (look) {
      look.Kill()
      look = null
    }
    const old = native
    native = null
    if (old) old.Kill()
    if (video != null) {
      ctx.services.Video.Release(video)
      video = null
    }
    preview = ""
  }
  function complete(id, ok) {
    if (id !== generation) return
    if (ok && repeat === "One") return start(index)
    if (ok && (index + 1 < queue.length || repeat === "All")) return start((index + 1) % queue.length)
    release()
    state = ok ? "Finished" : "Couldn’t play. Right-click for Quick Look."
    redraw()
  }
  function quick(path) {
    if (!supported(path)) return
    if (look) look.Kill()
    const proc = ctx.services.Process.Spawn({
      program: "/usr/bin/qlmanage",
      args: ["-p", absolute(path)],
    })
    look = proc
    proc.Exited.Connect(() => {
      if (look === proc) {
        look = null
        if (state === "Quick Look") {
          state = "Stopped"
          redraw()
        }
      }
    })
  }
  function nativeAudio(path, id) {
    const proc = ctx.services.Process.Spawn({
      program: "/usr/bin/swift",
      args: ["-e", bridge.audio],
      env: { MAESTRO_FILE: absolute(path), MAESTRO_VOLUME: String(gain) },
      keepStdin: true,
    })
    native = proc
    proc.Output.Connect((stream, text) => {
      if (proc !== native || id !== generation || stream !== "stdout") return
      for (const raw of text.split("\n")) {
        const fields = raw.trim().split(" ")
        if (fields[0] === "duration") {
          duration = Number(fields[1])
          state = "Playing"
        }
        if (fields[0] === "time") time = Number(fields[1])
      }
      changed.Fire()
    })
    proc.Exited.Connect((result) => {
      if (proc !== native || id !== generation) return
      native = null
      complete(id, result.code === 0)
    })
  }
  function watchVideo(id) {
    if (id !== generation || video == null) return
    const v = ctx.services.Video.State(video)
    if (v.status === "failed" || v.status === "ended") return complete(id, v.status === "ended")
    duration = v.duration
    time = v.time
    if (v.playing) state = "Playing"
    changed.Fire()
    timer = task.delay(0.4, () => watchVideo(id))
  }
  async function showMedia(path, id) {
    const kind = kindOf(path)
    const outside = path.startsWith("/")
    if (kind === "Images") {
      if (outside) {
        const out = await ctx.services.Process.RunAsync({
          program: "/usr/bin/python3",
          args: ["-I", "-c", bridge.thumbnail, absolute(path)],
          timeout: 12,
        })
        if (id !== generation) return
        if (out.ok && out.stdout.trim()) preview = "data:image/jpeg;base64," + out.stdout.trim()
      } else cover = ctx.services.Images.LoadWorkspace(path, { maxSize: 1280 })
      state = cover != null || preview ? "Preview" : "Use Quick Look"
      redraw()
      return
    }
    if (kind === "Video" && !outside) {
      video = ctx.services.Video.Open(path, { playing: true, muted: false, volume: gain })
      if (video == null) return complete(id, false)
      redraw()
      watchVideo(id)
      return
    }
    if (kind !== "Audio") {
      state = "Quick Look"
      quick(path)
      redraw()
      return
    }
    nativeAudio(path, id)
  }
  filter.Changed.Connect(() => {
    limit = 50
    if (queryTimer != null) task.cancel(queryTimer)
    if (worker && tab === "Library") {
      ++scan
      queryTimer = task.delay(0.09, () => {
        queryTimer = null
        search()
      })
    } else redraw()
  })

  function halt() {
    ++generation
    if (timer != null) task.cancel(timer)
    timer = null
    Audio.Stop()
  }
  function release() {
    closeMedia()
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
    if (i < 0 || i >= queue.length || !supported(queue[i])) return
    release()
    index = i
    const path = current(),
      id = generation
    recent = [path, ...recent.filter((p) => p !== path)].slice(0, 50)
    state = "Loading"
    save()
    try {
      if (
        path.startsWith("/") ||
        kindOf(path) !== "Audio" ||
        (extension(path) !== "mp3" && ctx.services.Process)
      ) {
        try {
          await showMedia(path, id)
        } catch {
          complete(id, false)
        }
        return
      }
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
    if (native || video != null) {
      const pause = state === "Playing"
      if (native) native.Write((pause ? "pause" : "resume") + "\n")
      else if (pause) ctx.services.Video.Pause(video)
      else ctx.services.Video.Play(video)
      state = pause ? "Paused" : "Playing"
      changed.Fire()
      return
    }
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
    if (native || video != null) {
      time = Math.max(0, Math.min(duration, seconds))
      if (native) native.Write("seek " + time + "\n")
      else ctx.services.Video.Seek(video, time)
      changed.Fire()
      return
    }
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
    if (native) native.Write("volume " + gain + "\n")
    if (video != null) ctx.services.Video.SetVolume(video, gain)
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
    if (supported(path)) System.Reveal(absolute(path))
  }
  function trackMenu(path) {
    if (!supported(path)) return undefined
    const directory = root
    return async ({ x = 0, y = 0 }) => {
      const action = await ctx.services.Menu.OpenAsync({
        x,
        y,
        label: name(path),
        items: [
          { id: "reveal", title: "Show in Finder" },
          { id: "copy", title: "Copy File Path" },
          { id: "folder", title: "Browse containing folder" },
          { id: "tag", title: "Edit tags…" },
          { id: "quick", title: "Quick Look" },
          { id: "queue", title: "Add to queue" },
        ],
      })
      if (directory !== root) return
      if (action === "reveal") reveal(path)
      if (action === "copy") System.CopyText(absolute(path))
      if (action === "folder") changeFolder(folder(absolute(path)))
      if (action === "tag") void tagFile(path)
      if (action === "quick") quick(path)
      if (action === "queue") add(path)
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
      video != null
        ? ui.video({ video, w: size, h: size })
        : preview
          ? ui.image({ src: preview, w: size, h: size, fit: "contain" })
          : cover != null
            ? ui.image({ image: cover, w: size, h: size, radius: 7, fit: "contain" })
            : disc(path || "", size)
    const sections = [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        line(narrow ? "MAESTRO" : "MAESTRO   /   MEDIA", 11, orange, "medium"),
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
            line(path ? title(path) : "Choose a file", narrow ? 15 : 18, white, "medium"),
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
            else if (matches().length) select(matches(), 0)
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
    if (
      path &&
      (kindOf(path) === "Images" ||
        kindOf(path) === "MIDI" ||
        (kindOf(path) === "Video" && path.startsWith("/")))
    ) {
      sections.splice(
        -3,
        3,
        ui.row({ align: "center", gap: 5, wrap: true }, [
          button("Previous", previous),
          button("Quick Look", () => quick(path), "primary"),
          button("Next", next),
          button("Edit tags", () => tagFile(path)),
        ]),
      )
    }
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
    if (worker && tab === "Library") return tracks
    return source.filter(
      (p) =>
        (!options.types.length || options.types.includes(kindOf(p))) &&
        (!options.ext || extension(p) === options.ext) &&
        (!label || tagsFor(p).includes(label)) &&
        q.split(" ").every((w) => (p + " " + tagsFor(p).join(" ")).toLowerCase().includes(w)),
    )
  }
  function browse() {
    const paths = matches()
    const queued = tab === "Queue"
    const rows = paths.slice(0, limit).map((path, i) => {
      const selected = queued ? index === i : current() === path
      const label = (kindOf(path) === "Images" || kindOf(path) === "MIDI" ? "Preview " : "Play ") + path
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
              onPress: () => select(paths, i),
            },
            [
              ui.box({ w: 25, center: true }, [
                line(selected ? "▶" : String(i + 1), 11, selected ? "text-interactive" : "text-weak"),
              ]),
              ui.col({ grow: 1, minW: 0, gap: 3 }, [
                line(name(path), 13, "text-strong", "medium"),
                line(
                  (details.get(path) || "") +
                    (tagsFor(path).length ? "   #" + tagsFor(path).join(" #") : ""),
                  11,
                ),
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
    if (paths.length > limit || (tab === "Library" && total > limit))
      rows.push(
        button("Show more", () => {
          limit += 50
          search()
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
                : scanning
                  ? "Searching…"
                  : hints
                    ? "No matches. Exit matches to see recent files."
                    : "No matches. Try Reset or choose another folder.",
          12,
        ),
      )
    const tabs = ["Library", "Queue", "Liked", "Recent"].map((t) =>
      button(
        t,
        () => {
          hints = null
          tab = t
          limit = 50
          filter.SetText("")
          search()
        },
        tab === t ? "contrast" : "ghost",
      ),
    )
    return ui.col({ w: "full", minH: 0, grow: 1, gap: 6 }, [
      ui.row({ gap: 2, w: "full", wrap: true }, tabs),
      ui.row({ align: "center", w: "full", wrap: true, gap: 3 }, [
        line(
          tab === "Library" && worker
            ? (scanning ? "Scanning · " : "") + total + " files"
            : paths.length + (paths.length === 1 ? " track" : " tracks"),
        ),
        ...(paths.length
          ? [
              button("Shuffle shown", () => {
                const list = mix(paths)
                if (queued) replace(list, 0)
                else select(list, 0)
              }),
            ]
          : []),
        ...(queued
          ? [
              button("Clear", () => {
                stop()
                queue = []
                index = -1
                save()
              }),
            ]
          : []),
      ]),
      ...(message && tab === "Library" ? [line(message)] : []),
      ui.col({ key: "tracks-" + tab + filter.Text(), w: "full", grow: 1, minH: 0, scrollY: true }, rows),
    ])
  }

  let pendingMatch = null
  function launchSearch() {
    if (!opened) return
    if (pendingMatch && Sessions.Routed()?.id === pendingMatch.session) {
      const match = pendingMatch.match
      touch({ types: [], ext: "", depth: true, order: "Newest" })
      directory = root
      resetView()
      if (match.names.length || match.takes.length || match.words.length > 1) hints = match
      else Toast.Error("No filenames or take labels", "Showing newest project media.")
    }
    pendingMatch = null
    refresh()
  }
  ctx.AddMenuItem({
    menu: "session.message",
    id: "find-media",
    title: "Find media from this message",
    run(_, context) {
      if (!context || !context.text) return
      pendingMatch = { match: messageHints(context.text), session: context.sessionId }
      Layout.OpenPanel("player", { sessionId: context.sessionId, mode: "select" })
      if (opened)
        task.defer(() => {
          if (pendingMatch) launchSearch()
        })
    },
  })
  ctx.AddPanel({
    id: "player",
    title: "Player",
    description: "Maestro Media Player",
    order: 36,
    onClose: () => {
      pendingMatch = null
      opened = false
      disposeSearch()
      stop()
    },
    render(view, props) {
      if (root !== props.directory || !opened) {
        opened = true
        disposeSearch()
        release()
        ++scan
        root = props.directory
        hints = null
        directory = locations.Get()[root] || root
        label = ""
        storage = Store.Value("music-" + root, { queue: [], index: -1, likes: [], recent: [] })
        const data = storage.Get()
        queue = data.queue.filter(supported)
        index = queue.length ? Math.max(0, Math.min(data.index, queue.length - 1)) : -1
        likes = data.likes.filter(supported)
        recent = data.recent.filter(supported)
        tracks = []
        tab = "Library"
        limit = 50
        filter.SetText("")
        task.defer(launchSearch)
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
        ...(wide ? [header()] : []),
        view.Memo("music", root + ":" + library.Version(), browse),
      ])
      if (wide)
        return ui.row({ w: "full", h: "full", pad: 12, gap: 16, align: "start" }, [
          ui.col({ w: deckWidth, h: "full", scrollY: true }, [player]),
          ui.col({ grow: 1, minW: 0, h: "full" }, [list]),
        ])
      return ui.col({ w: "full", h: "full", pad: 9, gap: 9 }, [header(), list, player])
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
      if (session) {
        Layout.OpenPanel("player", { sessionId: session.id, mode: "select" })
        task.delay(0.12, () => {
          filter.Focus()
          filter.SelectAll()
        })
      }
    },
  })
  ctx.AddCommand({
    id: "folder",
    title: "Choose media folder",
    group: "Player",
    slash: { name: "mediafolder" },
    requiresSession: true,
    run() {
      const session = Sessions.Routed()
      if (session) {
        Layout.OpenPanel("player", { sessionId: session.id, mode: "select" })
        task.delay(0.15, pickFolder)
      }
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
