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
function host(read = async () => frames()) {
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
    require: (id) => (id.endsWith("/ui") ? ui : { defineWindow: (fn) => fn(ctx) }),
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
      return press("Open MP3")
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
  await h.pick(["/work/file.mp3", "/other/b.mp3"])
  assert.equal(h.calls.at(-1), "Choose workspace MP3s")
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
