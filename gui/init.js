const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const bridge = require("./bridge.js")

const name = (path) => path.split("/").pop()
const title = (path) => name(path).slice(0, name(path).lastIndexOf(".")).split("_").join(" ")
const folder = (path) => path.slice(0, path.lastIndexOf("/") + 1).slice(0, -1) || "Workspace"
const clock = (seconds) =>
  Math.floor(seconds / 60) + ":" + ("0" + Math.floor(seconds % 60)).slice(-2)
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
for (const kind of Object.keys(groups))
  for (const ext of groups[kind].split(" ")) formats[ext] = kind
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
  const paths = []
  const names = []
  const add = (value) => {
    let path = clean(value)
      .replace(/^file:\/\//, "")
      .replace(/^\.\//, "")
    try {
      path = decodeURIComponent(path)
    } catch {}
    if (!supported(path) || path.length > 1200) return
    if (path.includes("/") && !paths.includes(path) && paths.length < 30) paths.push(path)
    if (names.length < 40 && !names.includes(name(path))) names.push(name(path))
  }
  for (const item of raw.match(/\]\([^)\n]+\)|["'`<][^"'`<>\n]+["'`>]/g) || [])
    add(item.slice(item.startsWith("](") ? 2 : 1, -1))
  for (const item of raw.match(/[^\s`"'<>()[\]|]+\.[a-z0-9]{2,5}\b/g) || []) add(item)
  // Unquoted names with spaces can begin anywhere in a sentence.
  // Keep bounded suffixes, and prefer a full folder match over a bare name.
  for (const line of raw.split(/[\n,;|]/)) {
    if (!line.includes(".") || names.length >= 35) continue
    const tokens = line.trim().split(/\s+/)
    for (let i = 1; i < tokens.length; i++) {
      if (!supported(tokens[i]) || tokens[i].includes("/")) continue
      for (let j = Math.max(0, i - 7); j < i; j++) {
        const candidate = tokens.slice(j, i + 1).join(" ")
        if (
          !/["'`<>()[\]]/.test(candidate) &&
          !tokens[j].includes("://") &&
          !tokens[i].includes("/")
        )
          add(candidate)
      }
      if (names.length >= 35) break
    }
  }
  for (const item of raw.match(/\b(?:take|version)\s*\d{1,3}\b/g) || []) {
    const key = item.replace(/\s/g, "")
    if (!takes.includes(key)) takes.push(key)
  }
  const stop =
    "this that with from were have your here they their into what where then these those been there just file files audio video image media".split(
      " ",
    )
  return {
    takes: takes.slice(0, 24),
    paths: paths.slice(0, 30),
    names: names.slice(0, 40),
    words: [...new Set(words.filter((w) => w.length >= 4 && !stop.includes(w)))].slice(0, 180),
  }
}

function messageText(parts, nested = false) {
  if (!Array.isArray(parts)) return ""
  return parts
    .slice(-80)
    .map((p) => {
      if (p?.type === "text" && typeof p.text === "string") return p.text.slice(-6000)
      if (p?.type === "file" && typeof p.filename === "string") return '"' + p.filename + '"'
      if (!nested && p?.type === "tool" && p.state?.status === "completed")
        return (
          messageText(p.state.content, true).slice(-2000) ||
          String(p.state.output || "").slice(-2000)
        )
      return ""
    })
    .join("\n")
    .trim()
    .slice(-24000)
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
  const big = (p, base) =>
    ((bytes[p] * base + bytes[p + 1]) * base + bytes[p + 2]) * base + bytes[p + 3]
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
              (bytes[j] === 137 &&
                bytes[j + 1] === 80 &&
                bytes[j + 2] === 78 &&
                bytes[j + 3] === 71)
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
    metadata: false,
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
    revisions = new Map(),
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
  const bookmarks = Store.Value("maestro-places", [])
  const searches = Store.Value("maestro-search", { saved: [], recent: [] })
  const additions = Store.Value("maestro-added", [])
  const sessions = Store.SessionValue?.("maestro-outputs", [])
  let back = [],
    forward = [],
    allPlaces = false,
    focusRow = -1,
    page = 0,
    grid = false,
    sheet = 0,
    paneWidth = 320
  let scope = "",
    relatedPath = "",
    onlyPaths = null,
    pendingList = null,
    analysisStatus = "",
    routed = ""
  const roots = () => (allPlaces ? bookmarks.Get().filter((p) => p !== directory) : [])
  const resultPath = (p) => localPath(p.startsWith("/") ? p : directory + "/" + p)
  const rememberQuery = () => {
    const text = filter.Text().trim()
    if (!text || text.startsWith("/") || text.length > 300) return
    const state = searches.Get()
    searches.Set({
      ...state,
      recent: [text, ...state.recent.filter((x) => x !== text)].slice(0, 12),
    })
  }
  let batchId = 0,
    intent = 0,
    takeA = "",
    takeB = ""
  function cancelPlaybackIntent() {
    pendingList = null
    playAfter = -1
    ++pathRequest
    ++intent
  }
  function withResults(callback, kind = null) {
    if (!opened) return
    if (
      !worker ||
      tab !== "Library" ||
      (!scanning && !page && total <= tracks.length && resolved === scan)
    )
      return callback(matches().slice())
    if (pendingList) return
    pendingList = { id: --batchId, paths: [], callback }
    sendQuery(batchId, 0, kind)
    redraw()
  }
  function related(path) {
    const target = absolute(path)
    const same = target.startsWith(directory + "/") && options.depth
    if (!same) {
      directory = folder(target)
      allPlaces = false
    }
    resetView()
    touch({ types: [], ext: "", depth: true })
    relatedPath = target
    scope = "Related to " + name(path)
    if (same) search()
    else refresh()
  }
  function applyQuery(text, settings = null) {
    resetView()
    touch({
      types: settings?.types || [],
      ext: settings?.ext || "",
      order: settings?.order || "Newest",
    })
    label = settings?.label || ""
    filter.SetText(text)
    search()
  }
  async function searchMenu() {
    const state = searches.Get()
    const query = filter.Text().trim()
    const id = await menu("Searches", [
      { id: "save", title: "Save current search…" },
      ...state.saved.map((s, i) => ({ id: "s" + i, title: "★ " + s.title })),
      ...state.recent.map((s, i) => ({ id: "r" + i, title: s })),
      { id: "meta", title: (options.metadata ? "✓ " : "") + "Index media metadata" },
      { id: "help", title: "Search examples…" },
      { id: "clear", title: "Clear recent searches and folders" },
      { id: "forget", title: "Remove a saved search…" },
      { id: "history", title: "Clear playback history and player cache…" },
      { id: "session", title: "Forget session output history…" },
      { id: "erase", title: "Clear project library data…" },
    ])
    if (!id) return
    if (id === "save") {
      const title = await ctx.services.Dialog.PromptAsync({
        title: "Save a smart playlist",
        initial: query || label || options.ext || options.types.join(", "),
      })
      if (title?.trim())
        searches.Set({
          ...state,
          saved: [
            {
              title,
              text: query,
              label,
              types: options.types,
              ext: options.ext,
              order: options.order,
            },
            ...state.saved.filter((s) => s.title !== title),
          ].slice(0, 50),
        })
    } else if (id === "meta") {
      touch({ metadata: !options.metadata })
      search()
    } else if (id === "clear") {
      searches.Set({ ...state, recent: [] })
      touch({ recent: [] })
    } else if (id === "session") {
      const sid = routed
      if (
        sid &&
        (await ctx.services.Dialog.ConfirmAsync({
          title: "Forget session outputs?",
          body: "Clear this session’s remembered file paths and the recent additions list. Rune may report them again.",
        }))
      ) {
        sessions.Set(sid, [])
        generated.Set(sid, [])
        additions.Set([])
        applyQuery("")
      }
    } else if (id === "erase") {
      const before = root
      if (
        (await ctx.services.Dialog.ConfirmAsync({
          title: "Clear the library for " + name(root) + "?",
          body: "Remove this project’s playlists, ratings, notes, categories, play counts, favourites, recent tracks and queue. Files, shared tags and pins stay in place.",
          confirmLabel: "Clear library",
          destructive: true,
        })) &&
        opened &&
        before === root
      ) {
        stop()
        catalog.clearProject()
        resetCollections()
        likes = []
        recent = []
        queue = []
        index = -1
        takeA = takeB = ""
        save()
        changeFolder(root)
      }
    } else if (id === "history") {
      if (
        await ctx.services.Dialog.ConfirmAsync({
          title: "Clear recent tracks and player cache?",
          body: "Your files, tags and playlists stay in place.",
        })
      ) {
        recent = []
        catalog.clearCounts()
        clearPlayerData()
        save()
      }
    } else if (id === "forget") {
      const choice = await menu(
        "Searches",
        state.saved.map((s, i) => ({ id: "d" + i, title: s.title })),
      )
      if (choice)
        searches.Set({ ...state, saved: state.saved.filter((_, i) => choice !== "d" + i) })
    } else if (id === "help") {
      const text = await menu(
        "Searches",
        [
          "type:audio modified:today",
          "ext:flac",
          "size:>10mb",
          "tag:master",
          "duration:>3m",
          "bpm:120-140",
          "duplicate:name",
          "duplicate:size",
        ].map((s) => ({ id: s, title: s })),
      )
      if (text) applyQuery(text)
    } else {
      const i = Number(id.slice(1))
      if (id.startsWith("s")) applyQuery(state.saved[i].text, state.saved[i])
      else applyQuery(state.recent[i])
    }
  }
  function captureDiff(session, base, diff) {
    if (!sessions || !session || !base || !Array.isArray(diff)) return
    const paths = diff
      .filter((d) => d.status === "added" && supported(d.file))
      .map((d) => (d.file.startsWith("/") ? d.file : base + "/" + d.file))
      .filter((p) => p.startsWith(base + "/"))
    if (!paths.length) return
    const old = sessions.Get(session)
    sessions.Set(session, [...new Set([...paths, ...old])].slice(0, 1000))
    additions.Set([...new Set([...paths, ...additions.Get()])].slice(0, 1500))
    if (opened && routed === session && paths.some((p) => !old.includes(p))) {
      if (onlyPaths && scope !== "Generated in this session") {
        onlyPaths = scope === "Added in this session" ? sessions.Get(session) : additions.Get()
        search()
      } else {
        message = "Session added " + name(paths[0])
        redraw()
      }
    }
  }
  const server = ctx.services.Server
  server?.OnEvent("session.diff", { server: "local" }).Connect((e) => {
    const data = e.data?.properties || e.data?.data || e.data
    if (data?.sessionID)
      captureDiff(data.sessionID, e.directory || Sessions.Get(data.sessionID)?.directory, data.diff)
  })
  const generated = Store.SessionValue?.("maestro-generated", [])
  function captureAssets(sid, assets) {
    if (!generated || !sid || !Array.isArray(assets)) return
    const files = assets
      .filter(
        (a) =>
          a.sessionID === sid &&
          a.source === "generated" &&
          a.environmentID === "local" &&
          supported(a.path) &&
          a.path.startsWith("/"),
      )
      .map((a) => a.path)
    if (!files.length) return
    generated.Set(sid, [...new Set([...files, ...generated.Get(sid)])].slice(0, 1000))
    additions.Set([...new Set([...files, ...additions.Get()])].slice(0, 1500))
    if (opened && routed === sid) {
      if (scope === "Generated in this session" || scope === "Recent session additions") {
        onlyPaths = scope === "Generated in this session" ? generated.Get(sid) : additions.Get()
        search()
      } else {
        message = "Generated · " + name(files[0])
        redraw()
      }
    }
  }
  server?.OnEvent("session.asset.", { server: "local" }).Connect((e) => {
    const data = e.data?.properties || e.data?.data || e.data
    if (data?.asset) captureAssets(data.sessionID, [data.asset])
  })
  async function replyText(session, id) {
    const single = async () => {
      const msg = await localData(session, "/message/" + server.EncodeUri(id))
      return messageText(msg?.content || msg?.parts)
    }
    // A Rune footer can identify the first step of an entire assistant turn.
    // Stop at the next user prompt and never combine different turns.
    const list = await localData(session, "/message?order=desc&limit=40")
    if (!Array.isArray(list)) return single()
    const chronological = list.slice().reverse()
    const index = chronological.findIndex((m) => m.id === id)
    if (index < 0) return single()
    let begin = index
    while (begin > 0 && chronological[begin - 1].type === "assistant") begin--
    const parts = []
    for (let i = begin; i < chronological.length; i++) {
      const next = chronological[i]
      if (next.type === "user" || next.type === "compaction") break
      if (next.type === "assistant") parts.push(messageText(next.content))
    }
    return parts.join("\n").trim().slice(-24000) || single()
  }
  async function localData(session, path, experimental = false) {
    if (!server?.IsLocal() || !session || session.id !== Sessions.Routed()?.id) return
    try {
      const res = await server.RequestAsync(
        "GET",
        (experimental ? "/api/experimental/session/" : "/api/session/") +
          server.EncodeUri(session.id) +
          path,
        undefined,
        { directory: session.directory, timeout: 5 },
      )
      if (res.ok && session.id === Sessions.Routed()?.id) return res.json?.data || res.json
    } catch {}
  }
  async function discover() {
    const entries = [
      ["collection:generated", "Likely generated files"],
      ["generated", "Generated in this session"],
      ["session", "Added in this session"],
      ["recent", "Recent session additions"],
      ["", "Recently modified"],
      ["modified:today", "Today"],
      ["modified:week", "This week"],
      ["added:week", "Recently added on disk"],
      ["duplicate:name", "Same filename"],
      ["duplicate:size", "Same size"],
      ...[
        "masters",
        "renders",
        "artwork",
        "samples",
        "stems",
        "previews",
        "exports",
        "alternates",
      ].map((s) => ["collection:" + s, "Likely " + s]),
    ]
    const choice = await menu(
      "Discover",
      entries.map(([_, title], i) => ({ id: "c" + i, title })),
    )
    if (!choice) return
    const [text, title] = entries[Number(choice.slice(1))]
    if (text !== "session" && text !== "recent" && text !== "generated") {
      applyQuery(text)
      return
    }
    const session = Sessions.Routed()
    const project = root
    const diff = await localData(session, "/diff?context=0")
    const assets = await localData(session, "/asset?source=generated&order=desc&limit=200", true)
    if (!opened || !session || project !== root || Sessions.Routed()?.id !== session.id) return
    captureDiff(session.id, session.directory, diff)
    captureAssets(session.id, assets)
    resetView()
    scope = title
    onlyPaths =
      text === "generated"
        ? generated.Get(session.id)
        : text === "session"
          ? sessions.Get(session.id)
          : additions.Get()
    const reuse = directory === root && options.depth && allPlaces === (text === "recent")
    directory = root
    allPlaces = text === "recent"
    touch({ depth: true, types: [], ext: "", order: "Newest" })
    if (reuse && worker) search()
    else refresh()
  }
  function travel(stack, other) {
    if (!stack.length) return
    other.push(directory)
    changeFolder(stack.pop(), false)
  }

  function changeFolder(dir, record = true) {
    if (!opened) return
    dir = dir.replace(/\/+$/, "") || "/"
    if (!safe(dir) || !dir.startsWith("/")) return
    if (
      dir === "/" ||
      [
        "/System",
        "/Library",
        "/private",
        "/Users",
        "/usr",
        "/bin",
        "/var",
        "/etc",
        "/Applications",
      ].includes(dir)
    )
      return Toast.Error("Choose a media folder", "Select a project or a specific folder.")
    if (record && directory !== dir) {
      back = [...back, directory].slice(-32)
      forward = []
    }
    allPlaces = false
    directory = dir
    remember(dir)
    resetView()
    refresh()
  }
  function resetView() {
    scope = ""
    onlyPaths = null
    relatedPath = ""
    page = 0
    sheet = 0
    focusRow = -1
    grid = false
    pendingList = null
    hints = null
    tab = "Library"
    limit = 50
    label = ""
    filter.SetText("")
    redraw()
  }
  async function pickFolder() {
    if (!opened) return
    const before = root
    const dir = await Workspace.PickDirectoryAsync({ title: "Choose a media folder" })
    if (dir && opened && before === root) changeFolder(dir)
  }
  function goUp() {
    changeFolder(directory.slice(0, directory.lastIndexOf("/")) || "/")
  }
  async function menu(anchorKey, items) {
    return ctx.services.Menu.OpenAsync({ anchorKey, items, align: "start" })
  }
  async function places() {
    const pinned = bookmarks.Get()
    const entries = [
      ...new Set([
        root,
        ...pinned,
        "~/Music",
        "~/Downloads",
        "~/Desktop",
        "~/Movies",
        "~/Pictures",
        ...options.recent,
      ]),
    ]
    const id = await menu("Places", [
      { id: "pin", title: pinned.includes(directory) ? "Unpin this folder" : "Pin this folder" },
      { id: "multi", title: "Search project and pinned folders" },
      ...entries.map((p, i) => ({
        id: "d" + i,
        title: (p === root ? "Project · " : pinned.includes(p) ? "★ " : "") + p,
      })),
    ])
    if (!id) return
    if (id === "pin") {
      bookmarks.Set(
        pinned.includes(directory)
          ? pinned.filter((p) => p !== directory)
          : [directory, ...pinned].slice(0, 20),
      )
      redraw()
      return
    }
    if (id === "multi") {
      allPlaces = true
      directory = root
      resetView()
      touch({ depth: true })
      refresh()
      return
    }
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
    if (!values.length)
      return Toast.Error("No tags yet", "Right-click a file and choose Edit tags.")
    const id = await menu("Tags", [
      { id: "all", title: "All tags" },
      ...values.map((v, i) => ({ id: "t" + i, title: v })),
    ])
    if (id) {
      label = id === "all" ? "" : values[Number(id.slice(1))]
      page = 0
      sheet = 0
      focusRow = -1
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
    page = 0
    sheet = 0
    focusRow = -1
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
      page = 0
      sheet = 0
      focusRow = -1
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
      page = 0
      sheet = 0
      focusRow = -1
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
      ++scan
      partial = []
      pendingList = null
      sendQuery(scan, limit)
    }
    redraw()
  }
  function sendQuery(id, count, kind = null) {
    const prefix = directory + "/",
      tags = {},
      all = labels.Get()
    for (const p of Object.keys(all)) {
      if (p.startsWith(prefix)) tags[p.slice(prefix.length)] = all[p]
      else if (allPlaces) tags[p] = all[p]
    }
    worker.Write(
      JSON.stringify({
        id,
        text: filter.Text().trim(),
        hints,
        types: kind ? [kind] : options.types,
        ext: options.ext,
        label,
        tags,
        order: options.order,
        limit: count,
        offset: count ? page * limit : 0,
        metadata: !!options.metadata,
        related: relatedPath || undefined,
        only: onlyPaths || undefined,
      }) + "\n",
    )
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
      else if (file && supported(p)) {
        if (kindOf(p) === "Images") previewImages([localPath(p)], 0)
        else replace([localPath(p)], 0)
      } else Toast.Error("File or folder unavailable", p)
      return
    }
    if (pendingList && packet.id === pendingList.id) {
      if (packet.paths) {
        for (const p of packet.paths) if (supported(p)) pendingList.paths.push(resultPath(p))
      }
      if (packet.done) {
        const batch = pendingList
        pendingList = null
        batch.callback(batch.paths)
        redraw()
      }
      return
    }
    if (packet.id !== scan || tab !== "Library") return
    if (packet.items) {
      for (const item of packet.items) partial.push(item)
      return
    }
    tracks = []
    revisions = new Map()
    details = new Map()
    for (const [rel, date, size, summary, stamp] of partial) {
      const path = resultPath(rel)
      if (supported(path)) {
        tracks.push(path)
        revisions.set(path, String(stamp) + ":" + size)
        details.set(path, date + "  ·  " + friendlySize(size) + (summary ? "  ·  " + summary : ""))
      }
    }
    partial = []
    analysisStatus =
      options.metadata && packet.eligible ? "Tags " + packet.indexed + " / " + packet.eligible : ""
    total = packet.total
    if (packet.done) resolved = scan
    if (focusRow >= tracks.length) focusRow = -1
    if (packet.done && page > 0 && !tracks.length) {
      page = 0
      search()
      return
    }
    if (packet.done && playAfter === scan && tab === "Library") {
      playAfter = -1
      if (tracks.length) select(tracks, Math.max(0, focusRow))
    }
    counts = packet.counts
    scanning = !packet.done
    message = packet.errors ? packet.errors + " folders or files inaccessible" : ""
    redraw()
  }
  async function submit() {
    const input = clean(filter.Text())
    if (
      worker &&
      (input.startsWith("/") || input.startsWith("~/") || input.startsWith("file:///"))
    ) {
      worker.Write(JSON.stringify({ path: input, id: ++pathRequest }) + "\n")
      return
    }
    rememberQuery()
    if (queryTimer != null) search()
    if (worker && tab === "Library" && resolved !== scan) {
      playAfter = scan
      return
    }
    const paths = matches()
    if (paths.length) select(paths, Math.max(0, focusRow))
  }
  function disposeSearch() {
    pendingList = null
    analysisStatus = ""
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
    if (!opened || Layout.PanelState?.("player", routed) === "closed") return
    disposeSearch()
    page = 0
    sheet = 0
    focusRow = -1
    total = 0
    tracks = []
    revisions = new Map()
    details = new Map()
    counts = {}
    message = ""
    scanning = true
    if (ctx.services.Process && directory.startsWith("/")) {
      try {
        const proc = ctx.services.Process.Spawn({
          program: "/usr/bin/python3",
          args: [
            "-I",
            "-u",
            "-c",
            bridge.indexer,
            JSON.stringify([directory, options.depth, formats, roots()]),
          ],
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
  function scopedSearch() {
    return onlyPaths !== null || !!hints || !!relatedPath || directory !== root || allPlaces
  }
  async function workspaceSearch() {
    pendingList = null
    if (scopedSearch()) {
      tracks = []
      total = 0
      scanning = false
      message = "Folder helper unavailable. Check process access and refresh."
      redraw()
      return
    }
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
    cancelPlaybackIntent()
    const target = paths[i]
    if (!target) return
    rememberQuery()
    const kind = kindOf(target)
    if (kind === "Images") return previewImages(paths, i)
    if (tab === "Queue") return start(i)
    const play = (all) => {
      const list = all.filter((p) => kindOf(p) === kind)
      const at = list.indexOf(target)
      if (at >= 0) replace(list, at)
      else Toast.Error("File no longer listed", "Refresh to find the latest version.")
    }
    if (paths === tracks) withResults(play, kind)
    else play(paths)
  }
  async function choose() {
    const token = ++intent
    const before = root
    const files = await Workspace.PickFileAsync({
      title: "Open media",
      multiple: true,
      extensions: Object.keys(formats),
    })
    if (!opened || token !== intent || !files || !files.length || before !== root) return
    const paths = files.map(localPath)
    if (paths.length === 1 && supported(paths[0]) && kindOf(paths[0]) === "Images")
      return previewImages(paths, 0)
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
        button("Discover", discover),
        button("Searches", searchMenu),
        button("Up", goUp),
        button("Refresh", () => {
          tab = "Library"
          refresh()
        }),
      ]),
      ui.row({ w: "full", align: "center", gap: 3 }, [
        ...(back.length ? [button("←", () => travel(back, forward))] : []),
        ...(forward.length ? [button("→", () => travel(forward, back))] : []),
        ...path
          .split("/")
          .slice(1, -1)
          .slice(-2)
          .map((part, i, a) => {
            const parent = path
              .split("/")
              .slice(0, i - a.length)
              .join("/")
            return ui.box(
              {
                role: "button",
                label: "Go to " + parent,
                help: parent,
                maxW: 72,
                onPress: () => changeFolder(parent),
              },
              [line(part + " ›")],
            )
          }),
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
          [
            line(
              allPlaces ? "Project + " + roots().length + " folders" : name(path),
              12,
              "text-interactive",
              "medium",
            ),
          ],
        ),
        button(directory === root ? "Project root" : "Back to project", () => changeFolder(root)),
      ]),
      ...(scope
        ? [ui.row({ gap: 5, align: "center" }, [line(scope), button("Exit", () => applyQuery(""))])]
        : []),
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
        keys: ["ArrowUp", "ArrowDown", "Escape"],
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
            (t === "All" ? !options.types.length : options.types.includes(t))
              ? "contrast"
              : "ghost",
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
          const reuse = options.depth && worker
          touch({ types: [], ext: "", depth: true, order: "Newest" })
          resetView()
          if (reuse) search()
          else refresh()
        }),
      ]),
    ])
  }
  const positions = Store.Value("maestro-positions", [])
  const skipPref = Store.Value("maestro-skip", 10)
  const waves = new Map()
  let speed = 1,
    skip = skipPref.Get(),
    loopA = null,
    loopB = null,
    wave = [],
    fields = {},
    scrub = null,
    playId = -1,
    pendingOffset = 0
  let slides = [],
    slideIndex = 0,
    reference = "",
    zoom = 1,
    slideTimer = null,
    imageEpoch = 0
  const pictures = new Map()
  const imageSignal = ctx.CreateSignal()
  const dialog = ctx.services.Dialog
  function stopSlide() {
    if (slideTimer != null) task.cancel(slideTimer)
    slideTimer = null
  }
  function disposeDeck() {
    stopSlide()
    if (dialog && (dialog.IsOpen?.("viewer") || dialog.IsOpen?.("cinema"))) dialog.Close()
    reference = ""
    slides = []
    imageJobs.length = 0
    ++imageEpoch
    pictures.clear()
    waves.clear()
  }
  function clearPlayerData() {
    positions.Set([])
    playPath = ""
    waves.clear()
    pictures.clear()
    imageJobs.length = 0
    ++imageEpoch
  }
  async function probe(path, mode = kindOf(path)) {
    if (!supported(path) || !ctx.services.Process?.RunAsync) return null
    try {
      const out = await ctx.services.Process.RunAsync({
        program: "/usr/bin/python3",
        args: ["-I", "-c", bridge.thumbnail, absolute(path), mode],
        timeout: 18,
      })
      if (!out.ok) return null
      if (["poster", "thumb", "large"].includes(mode))
        return out.stdout.trim() ? "data:image/jpeg;base64," + out.stdout.trim() : null
      return JSON.parse(out.stdout)
    } catch {
      return null
    }
  }
  async function inspectFile(path) {
    const project = root
    const report = await probe(path)
    if (project !== root || !opened) return
    const info = report?.fields || {}
    const lines = Object.keys(info).map((k) => k + "   " + info[k])
    if (!lines.length) lines.push("Couldn’t read this file. Check access in Finder.")
    if (current() && current() !== path && Object.keys(fields).length) {
      lines.push("", "Now playing   " + name(current()))
      for (const k of [
        "Seconds",
        "BPM",
        "Key",
        "Audio",
        "Sample rate",
        "Bitrate",
        "Channels",
        "Resolution",
        "Frame rate",
      ])
        if (fields[k]) lines.push(k + "   " + fields[k])
    }
    await dialog.AlertAsync({ title: name(path), body: [absolute(path), "", ...lines].join("\n") })
  }
  // Prioritise the selected image and keep helper concurrency bounded during fast scrolling.
  let imageWorkers = 0
  const imageJobs = []
  function pumpPictures() {
    while (imageWorkers < 3 && imageJobs.length) {
      const job = imageJobs.shift()
      if (!pictures.has(job.key) || job.epoch !== imageEpoch) continue
      imageWorkers++
      void probe(job.path, job.mode).then((src) => {
        imageWorkers--
        if (job.epoch === imageEpoch && pictures.has(job.key)) {
          pictures.set(job.key, src || "failed")
          imageSignal.Fire()
          library.Fire()
        }
        pumpPictures()
      })
    }
  }
  function picture(path, mode, w, h) {
    const key = mode + ":" + absolute(path) + ":" + revisions.get(path)
    if (!pictures.has(key)) {
      if (pictures.size >= 48) pictures.delete(pictures.keys().next().value)
      pictures.set(key, "")
      const job = { path, mode, key, epoch: imageEpoch }
      if (mode === "large") imageJobs.unshift(job)
      else imageJobs.push(job)
      task.defer(pumpPictures)
    }
    const src = pictures.get(key)
    return src && src !== "failed"
      ? ui.image({ src, w, h, fit: "contain", radius: 5 })
      : ui.box({ w, h, center: true }, [line(src ? "Quick Look" : "Loading…")])
  }
  function gallery(paths, width) {
    const files = []
    for (let i = 0; i < paths.length; i++)
      if (["Images", "Video"].includes(kindOf(paths[i]))) files.push(i)
    const cols = Math.min(6, Math.max(2, Math.floor((width - 28) / 144)))
    const size = Math.max(66, Math.floor((width - 32) / cols) - 10)
    const height = Math.round(size * 0.74)
    // Rune 2.6.1 rejects ui.image inside a deferred virtualList row.
    // Build only a small sheet of tiles during the panel render.
    const batch = cols * 3
    const start = Math.min(Math.floor((files.length - 1) / batch), sheet) * batch
    const tiles = []
    for (
      let row = start / cols;
      row < Math.min((start + batch) / cols, Math.ceil(files.length / cols));
      row++
    ) {
      tiles.push(
        ui.row(
          { w: "full", gap: 8, py: 4 },
          files.slice(row * cols, (row + 1) * cols).map((i) => {
            const p = paths[i]
            return ui.frame(
              {
                key: "tile-" + i + p,
                role: "button",
                label: "Preview " + p,
                help: p,
                w: size,
                gap: 4,
                hover: "surface-hover",
                onContextMenu: trackMenu(p, tab === "Queue" ? i : -1),
                onPress: () =>
                  kindOf(p) === "Images" ? previewImages(paths, i) : select(paths, i),
              },
              [
                picture(p, kindOf(p) === "Images" ? "thumb" : "poster", size, height),
                line(name(p), 12, "text-strong"),
              ],
            )
          }),
        ),
      )
    }
    return ui.col({ grow: 1, minH: 0, w: "full", gap: 4 }, [
      ...(files.length > batch
        ? [
            ui.row({ align: "center", gap: 6 }, [
              ...(start
                ? [
                    button("Previous sheet", () => {
                      sheet = start / batch - 1
                      redraw()
                    }),
                  ]
                : []),
              line(start + 1 + "–" + Math.min(start + batch, files.length) + " of " + files.length),
              ...(start + batch < files.length
                ? [
                    button("Next sheet", () => {
                      sheet = start / batch + 1
                      redraw()
                    }),
                  ]
                : []),
            ]),
          ]
        : []),
      ui.col(
        {
          key: "gallery-" + page + "-" + start + "-" + filter.Text(),
          w: "full",
          grow: 1,
          minH: 0,
          scrollY: true,
        },
        tiles,
      ),
    ])
  }
  function previewImages(paths, i) {
    if (!supported(paths[i])) return
    if (!dialog || !ctx.AddDialog) return quick(paths[i])
    stopSlide()
    slides = paths.filter((p) => kindOf(p) === "Images")
    slideIndex = slides.indexOf(paths[i])
    if (slideIndex < 0) return
    zoom = 1
    dialog.Open("viewer")
  }
  function moveSlide(step) {
    if (slides.length) slideIndex = (slideIndex + step + slides.length) % slides.length
    imageSignal.Fire()
  }
  function scheduleSlide() {
    slideTimer = task.delay(4, () => {
      slideTimer = null
      if (!dialog.IsOpen?.("viewer")) return
      moveSlide(1)
      scheduleSlide()
    })
    imageSignal.Fire()
  }
  if (ctx.AddDialog) {
    ctx.AddDialog({
      id: "viewer",
      title: "Image preview",
      size: "x-large",
      onDismiss: stopSlide,
      render() {
        imageSignal.Version()
        const path = slides[slideIndex]
        if (!path) return null
        const pair = reference && reference !== path ? [reference, path] : [path]
        return ui.col({ w: "full", h: "full", pad: 14, gap: 10 }, [
          ui.row({ gap: 6, wrap: true }, [
            ...(slides.length > 1
              ? [
                  button("Previous", () => moveSlide(-1)),
                  line(slideIndex + 1 + " / " + slides.length),
                  button("Next", () => moveSlide(1)),
                  button(slideTimer != null ? "Pause slides" : "Slideshow", () => {
                    if (slideTimer != null) stopSlide()
                    else scheduleSlide()
                    imageSignal.Fire()
                  }),
                ]
              : []),
            button(reference ? "Unpin" : "Pin for comparison", () => {
              reference = reference ? "" : path
              imageSignal.Fire()
            }),
            button("Fit", () => {
              zoom = 1
              imageSignal.Fire()
            }),
            button("2×", () => {
              zoom = 2
              imageSignal.Fire()
            }),
            button("4×", () => {
              zoom = 4
              imageSignal.Fire()
            }),
            button("Quick Look", () => quick(path)),
            button(
              "Done",
              () => {
                stopSlide()
                dialog.Close()
              },
              "primary",
            ),
          ]),
          ui.row(
            { grow: 1, minH: 0, gap: 12, w: "full" },
            pair.map((p) =>
              ui.frame(
                {
                  key: "image-" + p,
                  onContextMenu: trackMenu(p),
                  grow: 1,
                  minW: 0,
                  h: "full",
                  gap: 6,
                },
                [
                  line(name(p), 14, "text-strong", "medium"),
                  line(folder(p)),
                  ui.box({ grow: 1, minH: 0, w: "full", scrollX: zoom > 1, scrollY: zoom > 1 }, [
                    picture(p, "large", zoom * 100 + "%", zoom * 100 + "%"),
                  ]),
                  ui.row({ gap: 5 }, [
                    button("Finder", () => reveal(p)),
                    button("Info", () => {
                      stopSlide()
                      void inspectFile(p)
                    }),
                  ]),
                ],
              ),
            ),
          ),
        ])
      },
    })
    ctx.AddDialog({
      id: "cinema",
      title: "Video",
      size: "fullscreen",
      render() {
        changed.Version()
        if (video == null) return null
        return ui.col({ w: "full", h: "full", pad: 12, gap: 6 }, [
          ui.box({ grow: 1, minH: 0, w: "full" }, [ui.video({ video, w: "full", h: "full" })]),
          ui.row({ align: "center", gap: 8 }, [
            button(state === "Playing" ? "Pause" : "Resume", toggle),
            line(clock(time)),
            slider("Video seek", time / (duration || 1), (f) => seek(f * duration)),
            line(clock(duration)),
            button("Done", () => dialog.Close()),
          ]),
        ])
      },
    })
  }
  function compareTake(path) {
    if (!supported(path)) return
    if (kindOf(path) === "Images") {
      const list = matches().filter((p) => kindOf(p) === "Images")
      if (!list.includes(path)) list.unshift(path)
      if (!reference) reference = path
      previewImages(list, list.indexOf(path))
      return
    }
    if (
      kindOf(path) === "Audio" &&
      current() &&
      current() !== path &&
      kindOf(current()) === "Audio" &&
      ![takeA, takeB].includes(path)
    ) {
      takeA = current()
      takeB = path
    }
    cancelPlaybackIntent()
    const at = queue.indexOf(path)
    if (at < 0) add(path)
    return start(at < 0 ? queue.length - 1 : at, time)
  }
  function rememberPosition() {
    if (!playPath || !duration) return
    const key = playPath
    const list = positions.Get().filter((item) => item[0] !== key)
    if (time >= 2 && time < duration - 1) list.unshift([key, time])
    positions.Set(list.slice(0, 100))
  }
  let playPath = ""
  function didPlay(id) {
    if (id === playId || id !== generation) return
    playId = id
    const path = current()
    playPath = absolute(path)
    recent = [path, ...recent.filter((p) => p !== path)].slice(0, 50)
    recordPlay(path)
    save()
  }
  function applyLoop() {
    if (native) native.Write("loop " + (loopA || 0) + " " + (loopB || 0) + "\n")
    changed.Fire()
  }
  async function playbackOptions() {
    const id = generation
    const bookmark = current() && positions.Get().find((x) => x[0] === absolute(current()))
    const items = [
      ...(current() ? [{ id: "info", title: "File information" }] : []),
      ...(bookmark ? [{ id: "resume", title: "Resume at " + clock(bookmark[1]) }] : []),
      ...(video != null
        ? [
            { id: "screen", title: "Full screen" },
            ...(state === "Paused" && fields["Frame rate"]
              ? [{ id: "frame", title: "Step one frame (approx.)" }]
              : []),
          ]
        : []),
      ...(native || video != null
        ? [
            { id: "a", title: "Set loop start at " + clock(time) },
            ...(loopA != null
              ? [
                  { id: "b", title: "Set loop end at " + clock(time) },
                  { id: "off", title: "Clear loop" },
                ]
              : []),
          ]
        : []),
      ...(native
        ? [0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => ({
            id: "rate" + n,
            title: (n === speed ? "✓ " : "") + "Speed " + n + "×",
          }))
        : []),
      ...[5, 10, 15, 30].map((n) => ({
        id: "skip" + n,
        title: (skip === n ? "✓ " : "") + "Jump " + n + " seconds",
      })),
    ]
    const result = await menu("Playback options", items)
    if (!result || generation !== id) return
    if (result === "info") return inspectFile(current())
    if (result === "screen") dialog.Open("cinema")
    if (result === "frame") seek(time + 1 / parseFloat(fields["Frame rate"]))
    if (result === "resume") {
      if (active()) seek(bookmark[1])
      else return start(index, bookmark[1])
    }
    if (result === "a") {
      loopA = time
      loopB = null
      applyLoop()
    }
    if (result === "b") {
      if (time <= loopA + 0.2)
        return Toast.Error("Move past the loop start", "Choose an end at least 0.2 seconds later.")
      loopB = time
      applyLoop()
      seek(loopA)
    }
    if (result === "off") {
      loopA = loopB = null
      applyLoop()
    }
    if (result.startsWith("rate") && native) {
      speed = Number(result.slice(4))
      native.Write("rate " + speed + "\n")
    }
    if (result.startsWith("skip")) {
      skip = Number(result.slice(4))
      skipPref.Set(skip)
    }
    changed.Fire()
  }

  function closeMedia(closeViewer) {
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
    if (dialog?.IsOpen?.("cinema")) dialog.Close()
    if (closeViewer && dialog?.IsOpen?.("viewer")) {
      stopSlide()
      dialog.Close()
    }
  }
  let failedTracks = 0
  function complete(id, ok) {
    if (id !== generation) return
    if (ok) time = duration
    if (!ok && index + 1 < queue.length && failedTracks++ < 4) {
      Toast.Error("Skipped " + name(current()), "Check access or try Quick Look.")
      return start(index + 1, 0, true)
    }
    if (ok && repeat === "One") return start(index)
    if (ok && (index + 1 < queue.length || repeat === "All"))
      return start((index + 1) % queue.length)
    release(false)
    state = ok ? "Finished" : "Couldn’t play. Right-click for Quick Look."
    redraw()
  }
  function quick(path) {
    if (!opened || !supported(path)) return
    if (!ctx.services.Process)
      return Toast.Error("Quick Look unavailable", "Check Maestro’s process permission.")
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
    const key = absolute(path)
    const cached = waves.get(key)
    const proc = ctx.services.Process.Spawn({
      program: "/usr/bin/swift",
      args: ["-e", bridge.audio],
      env: {
        MAESTRO_FILE: key,
        MAESTRO_VOLUME: String(gain),
        MAESTRO_OFFSET: String(pendingOffset),
        MAESTRO_RATE: String(speed),
        MAESTRO_WAVE: cached?.version || "",
      },
      keepStdin: true,
    })
    native = proc
    let ended = false
    proc.Output.Connect((stream, text) => {
      if (proc !== native || id !== generation || stream !== "stdout") return
      for (const raw of text.split("\n")) {
        const parts = raw.trim().split(" ")
        if (parts[0] === "duration") {
          duration = Number(parts[1])
          time = Number(parts[2]) || 0
          if (cached && cached.version === parts[3]) wave = cached.wave
          state = "Playing"
          didPlay(id)
        }
        if (parts[0] === "ended") ended = true
        if (parts[0] === "time") time = Math.max(0, Number(parts[1]) || 0)
        if (parts[0] === "wave" && parts.length === 82) {
          wave = parts.slice(2).map(Number)
          if (waves.size >= 40) waves.delete(waves.keys().next().value)
          waves.set(key, { version: parts[1], wave })
        }
      }
      changed.Fire()
    })
    proc.Exited.Connect((result) => {
      if (proc !== native || id !== generation) return
      native = null
      if (
        !ended &&
        state === "Loading" &&
        !path.startsWith("/") &&
        ctx.services.Audio.PlayFileAsync
      ) {
        fallback = true
        void sound()
        return
      }
      complete(id, result.code === 0 && ended)
    })
  }
  function watchVideo(id) {
    if (id !== generation || video == null) return
    const v = ctx.services.Video.State(video)
    if (v.status === "failed" || v.status === "ended") return complete(id, v.status === "ended")
    duration = v.duration
    time = v.time
    if (v.playing) {
      state = "Playing"
      didPlay(id)
      if (pendingOffset > 0 && duration > 0) {
        if (pendingOffset < duration) seek(pendingOffset)
        pendingOffset = 0
      }
      if (loopB != null && time >= loopB) seek(loopA)
    }
    changed.Fire()
    timer = task.delay(0.4, () => watchVideo(id))
  }
  async function showMedia(path, id) {
    const kind = kindOf(path)
    const outside = path.startsWith("/")
    if (kind === "Images") {
      if (outside) {
        const src = await probe(path, "large")
        if (id !== generation) return
        preview = src || ""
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
  filter.KeyPressed?.Connect((key) => {
    if (key === "Escape") {
      applyQuery("")
      return
    }
    const paths = matches()
    focusRow = Math.min(paths.length - 1, Math.max(0, focusRow + (key === "ArrowUp" ? -1 : 1)))
    redraw()
  })
  filter.Changed.Connect(() => {
    pendingList = null
    page = 0
    sheet = 0
    focusRow = -1
    limit = 50
    if (queryTimer != null) task.cancel(queryTimer)
    if (worker && tab === "Library") {
      ++scan
      queryTimer = task.delay(0.045, () => {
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
  function release(closeViewer = true) {
    // Stop all transports before touching persistent storage.
    halt()
    closeMedia(closeViewer)
    try {
      rememberPosition()
    } catch {
      Toast.Error("Position unavailable", "Couldn’t save the last playback position.")
    }
    playPath = ""
    loopA = loopB = scrub = null
    wave = []
    fields = {}
    pendingOffset = 0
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
    if (ok) didPlay(id)
    complete(id, ok)
  }

  async function start(i, offset = 0, recovering = false) {
    if (!opened || (server && !server.IsLocal())) return
    if (i < 0 || i >= queue.length || !supported(queue[i])) return
    release(false)
    index = i
    const path = current(),
      id = generation
    if (!recovering) failedTracks = 0
    pendingOffset = offset
    if (ctx.services.Process)
      void probe(path).then((report) => {
        if (!report || id !== generation) return
        fields = report.fields
        if (report.art) preview = "data:image/jpeg;base64," + report.art
        changed.Fire()
      })
    state = "Loading"
    save()
    try {
      if (path.startsWith("/") || kindOf(path) !== "Audio" || ctx.services.Process?.Spawn) {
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
    if (state === "Loading") return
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
    if (!Number.isFinite(seconds)) return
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

  const collectionTools = require("./collections.js")
  const undo = []
  let queueVersion = 0
  const catalog = collectionTools.collections({
    services: ctx.services,
    absolute,
    localPath,
    supported,
    redraw,
    addMany,
    restore: restoreQueue,
    tags: labels,
    search,
    formats,
    menu,
    undo: undoQueue,
    withResults: (callback) => withResults(callback),
    clearRecent() {
      recent = []
      save()
    },
  })

  function resetCollections() {
    undo.length = 0
    queueVersion++
    catalog.reset(root)
  }
  function recordPlay(path) {
    catalog.record(path)
  }
  function reviewLabel(path) {
    const text = catalog.label(path)
    return text ? text.trim() + "  ·  " : ""
  }
  function toggleSelection(path) {
    catalog.toggle(path)
  }
  function collectionMenu() {
    return catalog.open(queue, undo.length)
  }

  // Queues are replaced, never mutated, so snapshots can share the same arrays.
  function checkpoint() {
    undo.push({ paths: queue, at: index })
    let size = 0
    for (let i = undo.length - 1; i >= 0; i--) {
      size += undo[i].paths.length
      if (undo.length - i > 20 || (size > 200000 && i < undo.length - 1)) {
        undo.splice(0, i + 1)
        break
      }
    }
    queueVersion++
  }

  function undoQueue() {
    const snapshot = undo.pop()
    if (!snapshot) return
    queueVersion++
    if (current() !== snapshot.paths[snapshot.at]) stop()
    queue = snapshot.paths
    index = snapshot.at
    save()
  }

  function clearQueue() {
    if (!queue.length) return
    checkpoint()
    stop()
    queue = []
    index = -1
    save()
  }

  function restoreQueue(paths) {
    const items = paths.filter(supported)
    if (!items.length) return
    checkpoint()
    const at = active() ? items.indexOf(current()) : -1
    if (at < 0) stop()
    queue = items
    index = Math.max(at, 0)
    resetView()
    tab = "Queue"
    save()
  }

  function replace(paths, at) {
    if (!paths.length || !supported(paths[at])) return
    checkpoint()
    queue = paths.slice()
    start(at)
  }

  function addMany(paths, playNext = false) {
    const items = paths.filter(supported)
    if (!items.length) return
    checkpoint()
    const at = playNext ? index + 1 : queue.length
    queue = queue.slice(0, at).concat(items, queue.slice(at))
    if (index < 0) index = 0
    save()
  }

  function add(path) {
    addMany([path])
  }

  function remove(i) {
    if (i < 0 || i >= queue.length) return
    checkpoint()
    if (i === index) stop()
    queue = queue.filter((_, n) => n !== i)
    if (i < index || index >= queue.length) index--
    save()
  }

  function move(from, to) {
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      from >= queue.length ||
      to < 0 ||
      to >= queue.length ||
      from === to
    )
      return
    checkpoint()
    const result = collectionTools.moved(queue, index, from, to)
    queue = result.items
    index = result.index
    save()
  }

  function queueRow(row, i) {
    const group = "maestro-queue-" + queueVersion
    return ui.dropZone(
      {
        key: "drop-" + i,
        w: "full",
        group,
        onDrop: (event) => {
          if (!event.data || group !== "maestro-queue-" + queueVersion) return
          const from = Number(event.data)
          if (from === i) return
          const slot = event.placement === "after" ? i + 1 : i
          move(from, slot > from ? slot - 1 : slot)
        },
      },
      [
        ui.dragItem(
          {
            key: "drag-" + i,
            w: "full",
            group,
            data: String(i),
            cursor: "grab",
            help: "Drag to reorder or right-click to move",
          },
          [row],
        ),
      ],
    )
  }

  function like(path) {
    likes = likes.includes(path) ? likes.filter((p) => p !== path) : [path, ...likes]
    save()
  }

  function stop() {
    cancelPlaybackIntent()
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
  async function openLocal(path, mode) {
    const target = absolute(path)
    const destination = mode === "directory" ? folder(target) : target
    if (!safe(destination) || !destination.startsWith("/")) return
    try {
      const out = await ctx.services.Process.RunAsync({
        program: "/usr/bin/python3",
        args: ["-I", "-c", collectionTools.openLocal, destination, mode],
        timeout: 8,
      })
      if (out.ok) return
    } catch {}
    Toast.Error("Couldn’t open " + name(path), "Try Show in Finder and check file permissions.")
  }

  function trackMenu(path, queueIndex = -1) {
    if (!supported(path)) return undefined
    const project = root
    const version = queueVersion
    return async ({ x = 0, y = 0 }) => {
      const review = catalog.info(path)
      const queued = queueIndex >= 0 && queue[queueIndex] === path
      const action = await ctx.services.Menu.OpenAsync({
        x,
        y,
        label: name(path),
        items: [
          { id: "reveal", title: "Show in Finder" },
          { id: "play", title: kindOf(path) === "Images" ? "Preview image" : "Play" },
          { id: "quick", title: "Quick Look" },
          { id: "info", title: "File information", detail: catalog.plays(path) + " plays" },
          { id: "folder", title: "Browse containing folder" },
          {
            title: "Open or copy",
            children: [
              { id: "directory", title: "Open folder in Finder" },
              { id: "external", title: "Open in default app" },
              ...(kindOf(path) === "Images" ? [{ id: "preview", title: "Open in Preview" }] : []),
              { id: "copy", title: "Copy File Path" },
              { id: "relative", title: "Copy project-relative path" },
              { id: "name", title: "Copy filename" },
            ],
          },
          { kind: "separator" },
          { id: "related", title: "Find related takes" },
          ...(kindOf(path) !== "MIDI"
            ? [
                {
                  id: "compare",
                  title: kindOf(path) === "Images" ? "Compare images" : "Switch at current time",
                },
              ]
            : []),
          { id: "next", title: "Play next" },
          { id: "queue", title: "Add to queue" },
          ...(queued
            ? [
                { id: "up", title: "Move up", enabled: queueIndex > 0 },
                { id: "down", title: "Move down", enabled: queueIndex + 1 < queue.length },
                { id: "remove", title: "Remove from queue" },
              ]
            : []),
          { id: "playlist", title: "Add to playlist…" },
          { kind: "separator" },
          { id: "like", title: "Favourite", checked: likes.includes(path) },
          { id: "best", title: "Preferred take", checked: !!review.best },
          { id: "tag", title: "Edit tags…" },
          {
            title: "Rate and annotate",
            children: [
              { id: "note", title: "Edit notes…" },
              { id: "category", title: "Edit category…" },
              ...[5, 4, 3, 2, 1, 0].map((n) => ({
                id: "stars" + n,
                title: n ? "★".repeat(n) : "Unrated",
                checked: (review.stars || 0) === n,
              })),
            ],
          },
          {
            id: "select",
            title: "Select for batch",
            checked: catalog.selected(path),
            detail: "Playlists",
          },
        ],
      })
      if (!action || project !== root || !opened || (queued && version !== queueVersion)) return
      if (action === "reveal") reveal(path)
      if (action === "play") {
        if (kindOf(path) === "Images") previewImages([path], 0)
        else if (queued) start(queueIndex)
        else if (path === current()) {
          if (state !== "Playing") toggle()
        } else replace([path], 0)
      }
      if (action === "copy") System.CopyText(absolute(path))
      if (action === "relative") System.CopyText(collectionTools.relativeTo(absolute(path), root))
      if (action === "name") System.CopyText(name(path))
      if (action === "folder") changeFolder(folder(absolute(path)))
      if (["directory", "external", "preview"].includes(action)) await openLocal(path, action)
      if (action === "tag") await tagFile(path)
      if (action === "quick") quick(path)
      if (action === "queue") add(path)
      if (action === "next") addMany([path], true)
      if (action === "like") like(path)
      if (action === "playlist") await catalog.append([path])
      if (action === "select") toggleSelection(path)
      if (action === "note" || action === "category") await catalog.edit(path, action)
      if (action === "best") catalog.set(path, { best: !review.best })
      if (/^stars[0-5]$/.test(action)) catalog.set(path, { stars: Number(action.slice(5)) })
      if (action === "related") related(path)
      if (action === "info") await inspectFile(path)
      if (action === "compare") compareTake(path)
      if (queued && action === "up") move(queueIndex, queueIndex - 1)
      if (queued && action === "down") move(queueIndex, queueIndex + 1)
      if (queued && action === "remove") remove(queueIndex)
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
      node = ui.box(
        { w: d, h: d, radius: d / 2, fill: /** @type {Color} */ (fill), center: true },
        [node],
      )
    }
    return ui.box({ w: size, h: size, radius: 7, fill: color, center: true }, [node])
  }

  function slider(label, fraction, change) {
    const pos = label === "Seek" && scrub != null ? scrub : fraction
    const scale = wave.length ? Math.max(1, ...wave) : 1
    const pct = Math.max(0, Math.min(100, Math.round(pos * 100)))
    return ui.box(
      {
        key: label,
        label,
        help: label === "Seek" && wave.length ? "Drag to seek · Relative peaks" : label,
        grow: 1,
        minW: 30,
        h: 22,
        justify: "center",
        onDrag: (e) => {
          if (typeof e.fx !== "number") return
          if (e.phase === "up") {
            scrub = null
            change(e.fx)
          } else if (label === "Seek") {
            scrub = e.fx
            changed.Fire()
          }
        },
      },
      [
        label === "Seek" && wave.length
          ? ui.row(
              { w: "full", align: "center", gap: 1 },
              wave.map((v, i) =>
                ui.box(
                  {
                    grow: 1,
                    minW: 0,
                    h: Math.max(1, Math.round((22 * v) / scale)),
                    fill: i < wave.length * pos ? orange : "#858a96",
                  },
                  [],
                ),
              ),
            )
          : ui.box({ w: "full", h: 5, radius: 3, fill: "#494b54" }, [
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
        line(width < 300 ? "M" : "MAESTRO", 11, orange, "medium"),
        control("Playback options", "•••", playbackOptions, false, 32),
        ...(path ? [control("Show in Finder", "Finder", () => reveal(path), false, 65)] : []),
        control("Stop music", "■  Stop", stop, false, 76),
      ]),
      ...(artSize
        ? [
            ui.frame(
              { key: "cover", onContextMenu: trackMenu(path), w: "full", center: true, py: 6 },
              [artwork],
            ),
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
            line(
              path ? fields.Title || title(path) : "Choose a file",
              narrow ? 15 : 18,
              white,
              "medium",
            ),
            ...(fields.Artist || fields.Album
              ? [line([fields.Artist, fields.Album].filter(Boolean).join("  ·  "), 12, white)]
              : []),
            line(
              path
                ? [
                    extension(path).toUpperCase(),
                    fields.Bitrate,
                    fields["Sample rate"],
                    fields.Channels ? fields.Channels + " ch" : "",
                    fields.Resolution,
                    fields.BPM ? fields.BPM + " BPM" : "",
                    fields.Key,
                  ]
                    .filter(Boolean)
                    .join("  ·  ")
                : name(root),
              11,
              soft,
            ),
            ...(path && artSize ? [line(folder(path), 11, soft)] : []),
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
        line(clock(scrub == null ? time : scrub * duration), 11, soft),
        ...(duration
          ? [slider("Seek", time / duration, (f) => seek(f * duration))]
          : [ui.box({ grow: 1, h: 4, radius: 2, fill: "#41434a" }, [])]),
        line(duration ? clock(duration) : "–:––", 11, soft),
      ]),
      ui.row({ w: "full", justify: "center", gap: narrow ? 5 : 10, align: "center" }, [
        control("Previous track", "|◀", previous),
        control("Back " + skip + " seconds", "−" + skip, () => seek(time - skip)),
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
        control("Forward " + skip + " seconds", "+" + skip, () => seek(time + skip)),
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
    if (takeA && takeB && (path === takeA || path === takeB)) {
      const other = path === takeA ? takeB : takeA
      sections.push(
        ui.row({ w: "full", align: "center", gap: 5 }, [
          control(
            "Switch take at current time",
            path === takeA ? "To B" : "To A",
            () => compareTake(other),
            false,
            52,
          ),
          ui.box(
            {
              grow: 1,
              minW: 0,
              role: "button",
              label: "Compare " + name(other),
              help: absolute(other),
              onPress: () => inspectFile(other),
            },
            [line(name(other), 12, white)],
          ),
          control(
            "End comparison",
            "×",
            () => {
              takeA = takeB = ""
              redraw()
            },
            false,
            30,
          ),
        ]),
      )
    }
    if (loopA != null || (speed !== 1 && native))
      sections.push(
        line(
          [
            native ? speed + "×" : "",
            loopA == null
              ? ""
              : "A  " + clock(loopA) + "   B  " + (loopB == null ? "Set end in •••" : clock(loopB)),
          ]
            .filter(Boolean)
            .join("    "),
          11,
          white,
        ),
      )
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
    if (!worker && tab === "Library" && scopedSearch()) return []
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
    const renderRow = (i) => {
      const path = paths[i]
      const selected = queued ? index === i : current() === path
      const label =
        (kindOf(path) === "Images" || kindOf(path) === "MIDI" ? "Preview " : "Play ") + path
      const row = ui.frame(
        {
          direction: "row",
          onContextMenu: trackMenu(path, queued ? i : -1),
          key: "row-" + i + path,
          w: "full",
          align: "center",
          gap: 4,
          px: 5,
          py: 3,
          radius: 7,
          fill: i === focusRow ? "surface-selected" : selected ? "accent-subtle" : "bg-base",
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
                line(
                  i === focusRow
                    ? "›"
                    : selected && active()
                      ? state === "Paused"
                        ? "Ⅱ"
                        : state === "Loading"
                          ? "…"
                          : "▶"
                      : String(page * limit + i + 1),
                  11,
                  selected ? "text-interactive" : "text-weak",
                ),
              ]),
              ui.col({ grow: 1, minW: 0, gap: 3 }, [
                line(name(path), 13, "text-strong", "medium"),
                line(
                  [reviewLabel(path), details.get(path)].filter(Boolean).join("   ·   ") +
                    (tagsFor(path).length ? "   #" + tagsFor(path).join(" #") : ""),
                  11,
                ),
                line(folder(path), 11, "text-base"),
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
      return queued ? queueRow(row, i) : row
    }
    const rows = []
    if (!paths.length && onlyPaths && !scanning)
      rows.push(line("No confirmed files here. Try Discover → Today."))
    else if (!paths.length)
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
          page = 0
          sheet = 0
          focusRow = -1
          grid = false
          pendingList = null
          scope = ""
          relatedPath = ""
          onlyPaths = null
          tab = t
          limit = 50
          filter.SetText("")
          search()
        },
        tab === t ? "contrast" : "ghost",
      ),
    )
    return ui.col({ w: "full", minH: 0, grow: 1, gap: 6 }, [
      ui.row({ gap: 2, w: "full", wrap: true }, [...tabs, button("Playlists", collectionMenu)]),
      ui.row({ align: "center", w: "full", wrap: true, gap: 3 }, [
        line(
          tab === "Library" && worker
            ? (scanning ? "Scanning · " : "") + total + (total === 1 ? " file" : " files")
            : paths.length + (paths.length === 1 ? " track" : " tracks"),
        ),
        ...(paths.length
          ? [
              button("Shuffle", () => {
                const kind = paths.some((p) => kindOf(p) === "Audio") ? "Audio" : kindOf(paths[0])
                withResults((all) => {
                  const batch = mix(all.filter((p) => kindOf(p) === kind))
                  if (kind === "Images" && batch.length) previewImages(batch, 0)
                  else replace(batch, 0)
                }, kind)
              }),
              ...(queued ? [] : [button("+ Queue", () => withResults(addMany))]),
              ...(paths.some((p) => ["Images", "Video"].includes(kindOf(p)))
                ? [
                    button(grid ? "List" : "Gallery", () => {
                      sheet = 0
                      grid = !grid
                      redraw()
                    }),
                  ]
                : []),
              ...(focusRow >= 0 && paths[focusRow]
                ? [
                    button("Reveal", () => reveal(paths[focusRow])),
                    button("Preview", () => quick(paths[focusRow])),
                  ]
                : []),
              ...(page
                ? [
                    line("Page " + (page + 1)),
                    button("‹ Prev", () => {
                      page--
                      sheet = 0
                      focusRow = -1
                      search()
                    }),
                  ]
                : []),
              ...(tab === "Library" && total > (page + 1) * limit
                ? [
                    button("Next ›", () => {
                      page++
                      sheet = 0
                      focusRow = -1
                      search()
                    }),
                  ]
                : []),
              ...(pendingList
                ? [
                    line("Building queue…"),
                    button("Cancel", () => {
                      pendingList = null
                      redraw()
                    }),
                  ]
                : []),
            ]
          : []),
        ...(queued ? [button("Clear", clearQueue), button("Undo", undoQueue)] : []),
      ]),
      ...(message && tab === "Library" ? [line(message)] : []),
      ...(analysisStatus
        ? [line(analysisStatus)]
        : !options.metadata && /(?:^|\s)(duration|bpm|key):/i.test(filter.Text())
          ? [line("Enable Index media metadata in Searches.")]
          : []),
      paths.length
        ? grid && paths.some((p) => ["Images", "Video"].includes(kindOf(p)))
          ? gallery(paths, paneWidth)
          : ui.virtualList({
              key: "tracks-" + tab + page + filter.Text(),
              w: "full",
              grow: 1,
              minH: 0,
              scrollY: true,
              count: paths.length,
              version: library.Version(),
              estimatedRowHeight: 70,
              renderRow,
              scrollToIndex: focusRow >= 0 ? focusRow : undefined,
            })
        : ui.col({ grow: 1 }, rows),
    ])
  }

  let pendingMatch = null
  function launchSearch() {
    const previous = directory,
      previousDepth = options.depth,
      previousPlaces = allPlaces
    if (!opened) return
    if (pendingMatch && Sessions.Routed()?.id === pendingMatch.session) {
      const match = pendingMatch.match
      touch({ types: [], ext: "", depth: true, order: "Newest" })
      directory = root
      allPlaces = bookmarks.Get().length > 0
      resetView()
      if (match.names.length || match.takes.length || match.words.length > 1) hints = match
      else Toast.Error("No filenames or take labels", "Showing newest project media.")
    }
    pendingMatch = null
    if (
      worker &&
      previous === directory &&
      previousDepth === options.depth &&
      previousPlaces === allPlaces
    )
      search()
    else refresh()
  }
  function findMedia(sessionId, text) {
    if ((server && !server.IsLocal()) || !sessionId || !text || sessionId !== Sessions.Routed()?.id)
      return
    pendingMatch = { match: messageHints(text), session: sessionId }
    Layout.OpenPanel("player", { sessionId, mode: "select" })
    if (opened)
      task.defer(() => {
        if (pendingMatch) launchSearch()
      })
  }
  ctx.AddCodeBlockAction?.({
    id: "find-outputs",
    languages: [
      "bash",
      "sh",
      "zsh",
      "text",
      "json",
      "python",
      "javascript",
      "typescript",
      "console",
      "",
    ],
    icon: "search",
    title: "Find media in this block",
    run: (props) => findMedia(props.sessionId, props.code),
  })
  ctx.AddSlot?.({
    id: "reply-media",
    at: "session.message.footer",
    order: 80,
    render(_, props) {
      if (!props.messageId || !props.sessionId || !props.completed || !server?.IsLocal())
        return null
      return button("Find media", async () => {
        const session = Sessions.Routed()
        if (session?.id !== props.sessionId) return
        const text = await replyText(session, props.messageId)
        if (text) findMedia(session.id, text)
        else
          Toast.Error(
            "No media text available",
            "Right-click the reply and choose Find media from this message.",
          )
      })
    },
  })
  ctx.AddMenuItem({
    menu: "session.message",
    id: "find-media",
    title: "Find media from this message",
    run(_, context) {
      if (context) findMedia(context.sessionId, context.text)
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
      disposeDeck()
      stop()
    },
    render(view, props) {
      if (server && !server.IsLocal()) {
        if (opened) {
          opened = false
          disposeSearch()
          disposeDeck()
          stop()
          queue = []
          index = -1
        }
        return line("Open a local workspace to browse media.")
      }
      // Rune can render the outgoing pane again during a close transition.
      // Never let that draw recreate the supervised worker or hydrate a queue.
      if (!opened && (props.active === false || Layout.PanelState?.("player", props.sessionId) === "closed"))
        return null
      if (root !== props.directory || !opened) {
        opened = true
        cancelPlaybackIntent()
        disposeSearch()
        disposeDeck()
        release()
        back = []
        forward = []
        allPlaces = false
        resetView()
        ++scan
        root = props.directory
        takeA = takeB = ""
        resetCollections()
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
      const sid = Sessions.Routed()?.id
      if (sid !== routed) {
        routed = sid
        if (onlyPaths || hints) {
          resetView()
          task.defer(search)
        }
      }
      const width = props.width || 360
      const wide = width >= 720 && props.height >= 520
      const deckWidth = wide ? Math.min(392, Math.floor(width * 0.46)) : width
      paneWidth = width - deckWidth - 40 > 0 ? width - deckWidth - 40 : width - 18
      const size = wide ? Math.min(deckWidth - 32, Math.floor(props.height - 344)) : 0
      const player = view.Memo(
        "deck",
        root + ":" + changed.Version() + ":" + deckWidth + ":" + size,
        () => deck(deckWidth, size),
      )
      const list = ui.col({ grow: 1, minW: 0, minH: 0, gap: 8 }, [
        ...(wide ? [header()] : []),
        view.Memo("music", root + ":" + library.Version() + ":" + width, browse),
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
  ctx.AddCommand({
    id: "switch",
    title: "Switch comparison take",
    bind: "mod+shift+9",
    editable: true,
    group: "Player",
    run() {
      if (opened && takeA && takeB && (current() === takeA || current() === takeB))
        compareTake(current() === takeA ? takeB : takeA)
    },
  })
  ctx.AddCommand({
    id: "toggle",
    title: "Play or pause music",
    group: "Player",
    run: () => {
      if (opened) toggle()
    },
  })
  ctx.AddCommand({
    id: "reveal",
    title: "Show current track in Finder",
    group: "Player",
    run: () => {
      if (opened) reveal(current())
    },
  })
  for (const [id, title, run] of [
    ["prev", "Previous track", previous],
    ["preview", "Quick Look selected result", () => quick(matches()[Math.max(0, focusRow)])],
    ["finder", "Reveal selected result in Finder", () => reveal(matches()[Math.max(0, focusRow)])],
    ["undo-queue", "Undo queue change", undoQueue],
    ["compare", "Compare selected take", () => compareTake(matches()[Math.max(0, focusRow)])],
  ])
    ctx.AddCommand({
      id: String(id),
      title: String(title),
      group: "Player",
      editable: true,
      run() {
        if (opened && typeof run === "function" && (id === "undo-queue" || matches().length)) run()
      },
    })
  ctx.AddCommand({
    id: "next",
    title: "Next music track",
    group: "Player",
    run: () => {
      if (opened) next()
    },
  })
})
