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
function host(read = async () => frames(), Process, Server) {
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
      get: (_, key) => (p, children) => {
        if (key === "virtualList") return Array.from({ length: p.count }, (_, i) => p.renderRow(i))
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
    AddSlot(item) {
      commands[item.id] = item.render
    },
    AddCodeBlockAction(item) {
      commands[item.id] = item.run
    },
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
      Server,
      Sessions: { Routed: () => ({ id: "s", directory: root }) },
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
        SessionValue: (key, d) => ({
          Get: (id) => values.get(key + id) ?? d,
          Set: (id, x) => values.set(key + id, x),
        }),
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
      id.startsWith("./")
        ? require("./gui/" + id.slice(2))
        : id.endsWith("/ui")
          ? ui
          : { defineWindow: (fn) => fn(ctx) },
  }
  vm.runInNewContext(source, sandbox)
  function draw(directory = root) {
    root = directory
    actions.clear()
    menus.clear()
    return [panel.render({ Memo: (k, v, f) => f() }, { directory, width: 320 })].flat(Infinity)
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
    services: ctx.services,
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
module.exports = { host, tick, frames }
