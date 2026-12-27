const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const os = require("node:os")
const { spawnSync } = require("node:child_process")
const { host, tick } = require("./host.js")
const { moved, m3u, relativeTo, readPlaylist, openLocal } = require("./gui/collections.js")

test("queue moves preserve the active occurrence, including duplicates", () => {
  const queue = ["a", "b", "a", "c"]
  assert.deepEqual(moved(queue, 2, 0, 3), { items: ["b", "a", "c", "a"], index: 1 })
  assert.deepEqual(moved(queue, 0, 2, 0), { items: ["a", "a", "b", "c"], index: 1 })
  assert.deepEqual(moved(queue, 2, 2, 0), { items: ["a", "a", "b", "c"], index: 0 })
  assert.deepEqual(queue, ["a", "b", "a", "c"])
})

test("project-relative copies preserve spaces and external locations", () => {
  assert.equal(relativeTo("/Users/dev/work/Take 7.wav", "/Users/dev/work"), "Take 7.wav")
  assert.equal(relativeTo("/Users/dev/Music/音源.wav", "/Users/dev/work/a"), "../../Music/音源.wav")
  assert.equal(relativeTo("/Downloads/a.mp3", "/"), "Downloads/a.mp3")
})

test("M3U UTF-8 entries round-trip and line breaks cannot inject another record", () => {
  assert.equal(m3u(["/path/音源.wav", "/path/#1.wav"]), "#EXTM3U\n/path/音源.wav\n/path/#1.wav\n")
  assert.equal(m3u(["/path/one\n/path/two.mp3"]), null)
  assert.equal(m3u(["https://example.org/a.mp3"]), null)
})

test("playlist reader accepts relative and absolute paths and skips unsafe entries", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "media lists ")))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, "日本 Take 3.MP3")
  fs.writeFileSync(file, "")
  const link = path.join(dir, "alias.mp3")
  fs.symlinkSync(file, link)
  const playlist = path.join(dir, "sample.m3u8")
  fs.writeFileSync(
    playlist,
    [
      "\ufeff#EXTM3U",
      "#EXTINF:1,track",
      path.basename(file),
      file,
      "https://example.org/f.wav",
      link,
      "missing.mp3",
      "sample.m3u8",
      "//host/library/song.mp3",
    ].join("\r\n"),
  )
  const run = (code, ...args) =>
    spawnSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8" })
  const out = run(readPlaylist, playlist, '["mp3"]')
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(JSON.parse(out.stdout), [[file, file], 5])
  assert.equal(run(readPlaylist, file, '["mp3"]').status, 1)
  assert.equal(run(openLocal, link, "external").status, 1)
})

async function player() {
  const h = host()
  await tick()
  h.services.Toast.Success = () => {}
  h.services.Dialog = {
    PromptAsync: async () => "EP / Mixes",
    ConfirmAsync: async () => true,
    SelectAsync: async () => "0",
  }
  h.menu = async (action, row = "row-0a.mp3") => {
    h.draw()
    h.select(action)
    await h.menus.get(row)({ x: 1, y: 1 })
    await tick()
  }
  h.playlists = async (action) => {
    h.select(action)
    await h.press("Playlists")
  }
  return h
}

test("play next, reordering and undo preserve audio, clear and undo do not autoplay", async () => {
  const h = await player()
  await h.press("Play a.mp3")
  await h.menu("next", "row-1folder/B.MP3")
  await h.press("Queue")
  await h.menu("down")
  const read = () => h.values.get("music-/work")
  assert.equal(read().index, 1)
  assert.deepEqual([...read().queue], ["folder/B.MP3", "a.mp3", "folder/B.MP3"])
  assert.equal(h.pending.length, 1)
  await h.press("Undo")
  assert.equal(read().index, 0)
  await h.press("Clear")
  assert.equal(read().index, -1)
  await h.press("Undo")
  assert.equal(read().queue.length, 3)
  assert.equal(h.pending.length, 1)
})

test("save a playlist, append and restore, isolate projects and forget transient selection", async () => {
  const h = await player()
  await h.menu("queue")
  await h.playlists("save")
  await h.menu("playlist", "row-1folder/B.MP3")
  await h.menu("select")
  assert.equal(h.values.get("playlists-/work")[0].title, "EP / Mixes")
  h.draw("/other")
  await tick()
  await h.playlists("save")
  assert.equal(h.values.has("playlists-/other"), false)
  h.draw("/work")
  await tick()
  await h.playlists("load:0")
  assert.deepEqual([...h.values.get("music-/work").queue], ["a.mp3", "folder/B.MP3"])
  assert.equal(
    h.draw().some((s) => typeof s === "string" && s.includes("Selected")),
    false,
  )
  assert.equal(h.pending.length, 0)
})

test("ratings, preferences, category, notes and merged batch tags leave paths intact", async () => {
  const h = await player()
  await h.menu("best")
  await h.menu("stars5")
  await h.menu("category")
  await h.menu("note")
  const item = h.values.get("reviews-/work")["/work/a.mp3"]
  assert.equal(item.best, true)
  assert.equal(item.stars, 5)
  assert.equal(item.note, "EP / Mixes")
  assert.equal(item.category, "EP / Mixes")
  h.values.set("media-labels", { "/work/a.mp3": ["drums"] })
  h.services.Dialog.PromptAsync = async () => "Review, drums, review"
  await h.menu("select")
  await h.menu("select", "row-1folder/B.MP3")
  await h.playlists("tag")
  assert.deepEqual([...h.values.get("media-labels")["/work/a.mp3"]], ["drums", "review"])
  assert.deepEqual([...h.values.get("media-labels")["/work/folder/B.MP3"]], ["review", "drums"])
  await h.playlists("group:0")
  assert.deepEqual([...h.values.get("music-/work").queue], ["a.mp3"])
})

test("cancel a delayed edit on workspace switch", async () => {
  const h = await player()
  let finish
  h.services.Dialog.PromptAsync = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  const done = h.menu("note")
  await tick()
  h.draw("/other")
  finish("wrong project")
  await done
  assert.equal(h.values.has("reviews-/other"), false)
  assert.equal(h.values.has("reviews-/work"), false)
})

test("M3U import requires an explicit picker, never autoplays and exports absolute paths", async () => {
  const h = await player()
  let file
  h.services.Workspace.PickFileAsync = async () => ["/outside/mixes.m3u8"]
  h.services.Process = {
    async RunAsync({ program, args }) {
      assert.equal(program, "/usr/bin/python3")
      assert.equal(args[2], readPlaylist)
      assert.equal(args[3], "/outside/mixes.m3u8")
      return { ok: true, stdout: JSON.stringify([["/work/a.mp3", "/outside/日本 2.WAV"], 0]) }
    },
  }
  h.services.Dialog.PromptAsync = async (spec) => spec.initial
  h.services.Dialog.SelectAsync = async () => "m3u8"
  h.services.Workspace.SaveFileAsAsync = async (name, text) => {
    file = [name, text]
    return true
  }
  await h.playlists("import")
  const list = h.values.get("playlists-/work")[0]
  assert.equal(list.title, "mixes")
  assert.deepEqual([...list.paths], ["a.mp3", "/outside/日本 2.WAV"])
  await h.playlists("export:0")
  assert.deepEqual(file, ["mixes.m3u8", "#EXTM3U\n/work/a.mp3\n/outside/日本 2.WAV\n"])
  assert.equal(h.pending.length, 0)
})

test("playlist overwrite and deletion require confirmation", async () => {
  const h = await player()
  await h.menu("queue")
  await h.playlists("save")
  await h.menu("queue", "row-1folder/B.MP3")
  h.services.Dialog.ConfirmAsync = async () => false
  await h.playlists("save")
  await h.playlists("delete:0")
  assert.deepEqual([...h.values.get("playlists-/work")[0].paths], ["a.mp3"])
  h.services.Dialog.ConfirmAsync = async () => true
  await h.playlists("delete:0")
  assert.equal(h.values.get("playlists-/work").length, 0)
  assert.equal(h.values.get("music-/work").queue.length, 2)
})

test("queue undo is scoped to its project and cannot resurrect a previous selection", async () => {
  const h = await player()
  await h.menu("queue")
  await h.menu("queue", "row-1folder/B.MP3")
  h.draw("/other")
  await tick()
  await h.press("Queue")
  await h.press("Undo")
  assert.equal(h.values.has("music-/other"), false)
  h.draw("/work")
  await tick()
  assert.equal(h.values.get("music-/work").queue.length, 2)
})

test("unsuccessful external open offers Finder instead of silently failing", async () => {
  const h = await player()
  h.services.Process = { RunAsync: async () => ({ ok: false }) }
  await h.menu("external")
  assert.equal(h.calls.at(-1), "Couldn’t open a.mp3")
  assert.equal(h.pending.length, 0)
})
