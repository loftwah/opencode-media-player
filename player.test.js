const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const source = require("node:fs").readFileSync("gui/init.js", "utf8")
const tick = () => new Promise((resolve) => setImmediate(resolve))
function frames(count = 1000) {
  const bytes = new Uint8Array(count * 417)
  for (let i = 0; i < count; i++) bytes.set([255, 251, 144, 0], i * 417)
  return bytes
}
function host(read = async () => frames(), Process) {
  const calls = [],
    pending = [],
    actions = new Map(),
    menus = new Map(),
    commands = {},
    values = new Map(),
    timers = new Set()
  let panel,
    picked,
    query = "",
    root = "/work",
    change
  const ui = new Proxy(
    {},
    {
      get: () => (p, children) => {
        if (p.onContextMenu) menus.set(p.key, p.onContextMenu)
        if (p.onPress || p.onDrag) actions.set(p.label || p.text, p.onPress || p.onDrag)
        return typeof p === "string" ? p : children
      },
    },
  )
  function play(path, opts) {
    calls.push([path, opts.volume])
    return new Promise((resolve) => pending.push(resolve))
  }
  const ctx = {
    AddMenuItem(item) {
      commands[item.id] = item.run
    },
    AddPanel(p) {
      panel = p
    },
    AddCommand(c) {
      commands[c.id] = c.run
    },
    CreateSignal: () => ({ Fire() {}, Version: () => 0 }),
    CreateEditor: () => ({
      Changed: {
        Connect(fn) {
          change = fn
        },
      },
      Text: () => query,
      SetText: (t) => (query = t),
    }),
    services: {
      Process,
      Sessions: { Routed: () => ({ id: "s" }) },
      Layout: { OpenPanel: (id) => calls.push(id) },
      Menu: {
        OpenAsync: async (spec) => {
          calls.push(spec)
          return picked
        },
      },
      System: {
        CopyText: (t) => calls.push("copied " + t),
        Now: () => 1000,
        Reveal: (p) => calls.push(p),
      },
      Store: {
        Value: (key, d) => ({ Get: () => values.get(key) ?? d, Set: (x) => values.set(key, x) }),
      },
      Workspace: {
        SearchFilesAsync: async () => [
          "a.mp3",
          "folder/B.MP3",
          "fake.mp3.txt",
          "../bad.mp3",
          "https://example.com/z.mp3",
        ],
        ReadBytesAsync: read,
        PickFileAsync: async () => picked,
        Relative: (p, r) => (p.startsWith(r + "/") ? p.slice(r.length + 1) : null),
      },
      Toast: { Error: (title) => calls.push(title) },
      Audio: {
        Stop: () => calls.push("stop"),
        Pause: () => calls.push("pause"),
        Resume: () => calls.push("resume"),
        PlayFileAsync: play,
        PlayBytesAsync: (bytes, mime, opts) => play(bytes.length, opts),
      },
    },
  }
  const task = {
    defer: queueMicrotask,
    delay: (_, fn) => {
      timers.add(fn)
      return fn
    },
    cancel: (fn) => timers.delete(fn),
  }
  const sandbox = {
    module: {},
    task,
    require: (id) =>
      id === "./bridge.js"
        ? require("./gui/bridge.js")
        : id.endsWith("/ui")
          ? ui
          : { defineWindow: (fn) => fn(ctx) },
  }
  vm.runInNewContext(source, sandbox)
  function draw(directory = root) {
    root = directory
    actions.clear()
    menus.clear()
    return panel.render({ Memo: (k, v, f) => f() }, { directory, width: 320 }).flat(Infinity)
  }
  draw()
  async function press(label, event) {
    draw()
    assert.ok(actions.has(label), label)
    actions.get(label)(event)
    await tick()
    return draw()
  }
  return {
    draw,
    press,
    calls,
    pending,
    actions,
    menus,
    select: (id) => (picked = id),
    commands,
    timers,
    values,
    analyse: sandbox.analyse,
    close: panel.onClose,
    filter: (q) => {
      query = q
      change()
    },
    pick: (files) => {
      picked = files
      return press("Open file")
    },
  }
}
test("workspace index, exact reveal and multi-select", async () => {
  const h = host()
  await tick()
  assert.ok(h.draw().includes("2 tracks"))
  await h.press("Show in Finder folder/B.MP3")
  assert.equal(h.calls.at(-1), "/work/folder/B.MP3")
  assert.equal(h.pending.length, 0)
  await h.pick(["/work/f one.mp3", "/work/a.mp3"])
  assert.deepEqual(h.calls.at(-1), ["f one.mp3", 0.75])
  await h.pick(["/work/file.mp3", "/other/b.txt"])
  assert.equal(h.calls.at(-1), "Choose media files")
  h.commands.reveal()
  assert.equal(h.calls.at(-1), "/work/f one.mp3")
})
test("seek, change volume, pause, resume and stop ignore stale completions", async () => {
  const h = host()
  await tick()
  await h.press("Play a.mp3")
  await h.press("Forward 10 seconds")
  assert.ok(h.calls.at(-1)[0] < 417000)
  await h.press("Volume", { phase: "up", fx: 0.3 })
  assert.equal(h.calls.at(-1)[1], 0.3)
  await h.press("Pause")
  assert.equal(h.timers.size, 0)
  await h.press("Resume")
  assert.equal(h.timers.size, 1)
  h.commands.stop()
  h.pending.forEach((done) => done(true))
  await tick()
  assert.ok(h.draw().includes("Stopped   ·   1 / 2"))
  assert.equal(h.timers.size, 0)
})
test("filtering leaves playback untouched, likes and queue survive workspace switches", async () => {
  const h = host()
  await tick()
  await h.press("Play a.mp3")
  await h.press("Favourite")
  h.filter("folder")
  h.pending[0](true)
  await tick()
  assert.equal(h.calls.at(-1)[0], "folder/B.MP3")
  h.draw("/other")
  assert.ok(h.draw().includes("Ready"))
  h.draw("/work")
  assert.ok((await h.press("Liked")).includes("1 track"))
  assert.ok((await h.press("Queue")).includes("2 tracks"))
  h.close()
  assert.equal(h.calls.at(-1), "stop")
})
test("stop during read prevents playback", async () => {
  let finish
  const h = host(() => new Promise((resolve) => (finish = resolve)))
  await tick()
  await h.press("Play a.mp3")
  h.commands.stop()
  finish(frames())
  await tick()
  assert.equal(h.pending.length, 0)
})
test("basic mode and repeat one", async () => {
  const h = host(async () => null)
  await tick()
  await h.press("Play a.mp3")
  await h.press("Pause")
  assert.equal(h.calls.at(-1), "pause")
  await h.press("Resume")
  await h.press("Repeat Off")
  await h.press("Repeat All")
  h.pending[0](true)
  await tick()
  assert.equal(h.calls.at(-1)[0], "a.mp3")
})
test("index variable bit rates, reject invalid files and read embedded art", () => {
  const { analyse } = host()
  assert.equal(analyse(new Uint8Array(500)), null)
  const data = Buffer.concat([
    Buffer.from([
      73, 68, 51, 3, 0, 0, 0, 0, 0, 15, 65, 80, 73, 67, 0, 0, 0, 5, 0, 0, 0, 255, 216, 255, 0,
    ]),
    frames(2),
    Buffer.from([255, 251, 160, 0]),
    Buffer.alloc(518),
  ])
  const m = analyse(data)
  assert.equal(m.offsets.length, 3)
  assert.equal(m.art.length, 4)
})
test("track menu targets the clicked file, even when another track is playing", async () => {
  const h = host()
  await tick()
  await h.press("Play a.mp3")
  const point = { x: 12, y: 55 }
  h.select("reveal")
  await h.menus.get("row-1folder/B.MP3")(point)
  assert.equal(h.calls.at(-2).x, 12)
  assert.equal(h.calls.at(-2).items[0].title, "Show in Finder")
  assert.equal(h.calls.at(-1), "/work/folder/B.MP3")
  h.select("copy")
  await h.menus.get("now-playing")(point)
  assert.equal(h.calls.at(-1), "copied /work/a.mp3")
  assert.equal(h.pending.length, 1)
  assert.equal(h.timers.size, 1)
  h.select(null)
  await h.menus.get("now-playing")(point)
  assert.equal(h.calls.at(-1).y, 55)
})

const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { spawn } = require("node:child_process")
const library = {}
vm.runInNewContext(
  source.slice(source.indexOf("const name"), source.indexOf("module.exports")) +
    "\nglobalThis.formats=formats",
  library,
)
async function indexed(dir, depth, query = {}) {
  const proc = spawn("python3", [
    "-I",
    "-u",
    "-c",
    require("./gui/bridge.js").indexer,
    JSON.stringify([dir, depth, library.formats]),
  ])
  const timer = setTimeout(() => proc.kill(), 12000)
  try {
    proc.stdin.write(
      JSON.stringify({
        id: 1,
        text: "",
        types: [],
        ext: "",
        tags: {},
        label: "",
        order: "Newest",
        limit: 50,
        ...query,
      }) + "\n",
    )
    let rows = []
    for await (const line of require("node:readline").createInterface({ input: proc.stdout })) {
      const p = JSON.parse(line)
      if (p.items) rows.push(...p.items.map((i) => i[0]))
      else if (p.done) return rows
      else rows = []
    }
    throw Error("No index response")
  } finally {
    clearTimeout(timer)
    proc.kill()
  }
}
test("recursive, flat, typed, tagged and message searches against a local folder", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "maestro test "))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, "Band's Mix"))
  const song = "Band's Mix/shuffle-S1-dnb.MP3"
  for (const file of [song, "S2.mov", "S10.png", "score.mid", ".hidden.mp3", "file.txt"])
    fs.writeFileSync(path.join(dir, file), "")
  fs.symlinkSync(path.join(dir, song), path.join(dir, "link.mp3"))
  assert.equal((await indexed(dir, true)).length, 4)
  assert.equal((await indexed(dir, false)).length, 3)
  assert.deepEqual(await indexed(dir, true, { types: ["Audio"], text: "dnb band" }), [song])
  assert.deepEqual(await indexed(dir, true, { ext: "mov" }), ["S2.mov"])
  assert.deepEqual(await indexed(dir, true, { tags: { [song]: ["final"] }, label: "final" }), [song])
  assert.deepEqual(
    (await indexed(dir, true, { hints: library.messageHints("Takes S1 and S2") })).sort(),
    [song, "S2.mov"],
  )
  assert.deepEqual(
    await indexed(dir, true, { hints: library.messageHints("See [score](./score.mid)") }),
    ["score.mid"],
  )
})

test("a message opens a closed panel and waits for the index before searching", async () => {
  let output, latest
  const h = host(undefined, {
    Spawn: () => ({
      Output: {
        Connect(fn) {
          output = fn
        },
      },
      Exited: { Connect() {} },
      Kill() {},
      Write(line) {
        latest = JSON.parse(line)
      },
    }),
  })
  await tick()
  h.close()
  h.commands["find-media"]("message", {
    sessionId: "s",
    text: "Compare S1 and S2, then /other/demo.mp3",
  })
  await tick()
  h.draw()
  await tick()
  assert.equal(latest, undefined)
  output("stdout", '{"ready":true}')
  assert.deepEqual(latest.hints.takes, ["s1", "s2"])
  assert.deepEqual(latest.hints.names, ["demo.mp3"])
  assert.equal(latest.path, undefined)
  output("stdout", JSON.stringify({ id: latest.id, items: [["take-s1.mp3", "today", 100]] }))
  output("stdout", JSON.stringify({ id: latest.id, total: 1, done: true, counts: { Audio: 1 } }))
  assert.ok(h.draw().includes("take-s1.mp3"))
  assert.equal(h.pending.length, 0)
  await h.press("Show in Finder take-s1.mp3")
  assert.equal(h.calls.at(-1), "/work/take-s1.mp3")
})
