const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const { spawn } = require("node:child_process")
const { createInterface } = require("node:readline")
const { indexer } = require("./gui/bridge.js")

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "Maestro Library "))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const root = path.join(dir, "Songs")
  const extra = path.join(dir, "Other")
  for (const p of [root, extra]) fs.mkdirSync(p)
  const put = (name, bytes = "") => {
    const p = path.resolve(root, name)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, bytes)
    return p
  }
  return { root, extra, put }
}

function run(t, root, extras = [], recursive = true) {
  const formats = { mp3: "Audio", wav: "Audio", flac: "Audio", jpg: "Images", mov: "Video" }
  const proc = spawn("python3", [
    "-I",
    "-u",
    "-c",
    indexer,
    JSON.stringify([root, recursive, formats, extras]),
  ])
  const timer = setTimeout(() => proc.kill(), 15000)
  t.after(() => {
    clearTimeout(timer)
    proc.kill()
  })
  let errors = ""
  proc.stderr.on("data", (data) => (errors += data))
  const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]()
  let id = 0
  async function read(accept = () => true) {
    let items = []
    for (;;) {
      const { done, value } = await lines.next()
      if (done) throw Error("Indexer closed before completing search " + errors)
      const packet = JSON.parse(value)
      if (packet.id !== id) continue
      if (packet.items) items.push(...packet.items.map((row) => row[0]))
      else if (packet.paths) items.push(...packet.paths)
      else if (packet.done && accept(packet)) return { ...packet, items }
      else items = []
    }
  }
  const query = (text = "", options = {}, accept) => {
    proc.stdin.write(JSON.stringify({ id: ++id, text, ...options }) + "\n")
    return read(accept)
  }
  return { query, read }
}

test("search across locations, exact paths above filename and take hints, Unicode, tags and typo tolerance", async (t) => {
  const { root, extra, put } = fixture(t)
  const take = "Album/Été Take 3.mp3"
  const abs = put(take)
  const other = put("../Other/Été Take 3.mp3")
  put("Album/Été Take 30.mp3")
  put("Album/Été v4.wav")
  put("Album/Blue·Room Brass.mp3")
  put("Album/Blue·Room Grass.mp3")
  put("Album/$(nothing).mp3")
  const { query } = run(t, root, [extra, root])
  const hints = { takes: ["take3"], paths: ["./Album/Été%20Take%203.mp3"] }
  assert.deepEqual((await query("", { hints })).items, [take, other])
  assert.deepEqual((await query("", { hints: { takes: ["version4"] } })).items, [
    "Album/Été v4.wav",
  ])
  assert.deepEqual((await query("été", { only: [abs] })).items, [take])
  assert.deepEqual((await query("", { only: [] })).items, [])
  assert.deepEqual((await query("brsas blue room")).items, ["Album/Blue·Room Brass.mp3"])
  assert.equal((await query("brass room blue")).items[0], "Album/Blue·Room Brass.mp3")
  assert.deepEqual(
    (await query("tag:MASTER type:audio", { tags: { [other]: ["master"] } })).items,
    [other],
  )
  assert.deepEqual((await query("duplicate:name")).items.sort(), [take, other].sort())
  assert.equal((await query("", { related: abs })).total, 4)
  assert.equal((await query("collection:alternates")).total, 4)
  assert.equal((await query("nothing")).total, 1)
})

test("indexed pages, full queue, date and size ranges and invalid filters", async (t) => {
  const { root, put } = fixture(t)
  const names = Array.from(
    { length: 130 },
    (_, i) => "master-" + String(i).padStart(3, "0") + ".flac",
  )
  names.forEach((n, i) => put(n, Buffer.alloc(i * 2)))
  const old = put("cover.jpg")
  fs.utimesSync(old, 100, 100)
  const { query } = run(t, root)
  const { items, total } = await query("type:audio", { offset: 100, limit: 50, order: "Name" })
  assert.deepEqual(items, names.slice(100))
  assert.equal(total, names.length)
  assert.deepEqual(
    (await query("ext:flac modified:today", { limit: 0, order: "Name" })).items,
    names,
  )
  assert.equal((await query("size:>200b collection:masters added:week")).total, 29)
  assert.equal((await query("modified:bad")).total, 0)
  assert.equal((await query("duration:>3m")).total, 0)
  assert.equal((await query("type:images")).total, 1)
})

test("live index notices new folders, edits, removal and ignored symlinks without another request", async (t) => {
  const { root, put } = fixture(t)
  const { query, read } = run(t, root)
  assert.equal((await query("size:>1")).total, 0)
  const audio = put("New/Tune.mp3", "abc")
  fs.symlinkSync(audio, path.join(root, "Link.mp3"))
  assert.deepEqual((await read((p) => p.total > 0)).items, ["New/Tune.mp3"])
  put("New/Tune.mp3", "a")
  assert.equal((await read((p) => p.total === 0)).total, 0)
  assert.equal((await query()).total, 1)
  fs.rmSync(path.dirname(audio), { recursive: true })
  assert.equal((await read((p) => p.total === 0)).total, 0)
})

test("missing location, symlink root and inaccessible paths do not abort healthy roots", async (t) => {
  const { root, extra, put } = fixture(t)
  put("visible.wav")
  const link = path.join(extra, "alias")
  fs.symlinkSync(root, link)
  const { query } = run(t, root, [link, path.join(extra, "none")])
  const result = await query()
  assert.equal(result.errors, 2)
  assert.deepEqual(result.items, ["visible.wav"])
})

test(
  "opt-in metadata on a real WAV and corrupt stream",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const { root, put } = fixture(t)
    const b = Buffer.alloc(44 + 16000)
    b.write("RIFF")
    b.writeUInt32LE(b.length - 8, 4)
    b.write("WAVEfmt ", 8)
    b.writeUInt32LE(16, 16)
    b.writeUInt16LE(1, 20)
    b.writeUInt16LE(1, 22)
    b.writeUInt32LE(8000, 24)
    b.writeUInt32LE(16000, 28)
    b.writeUInt16LE(2, 32)
    b.writeUInt16LE(16, 34)
    b.write("data", 36)
    b.writeUInt32LE(16000, 40)
    put("tone.wav", b)
    put("broken.mp3", "invalid")
    const { query } = run(t, root)
    const result = await query("duration:0.9-1.1s", { metadata: true }, (p) => p.indexed === 2)
    assert.deepEqual(result.items, ["tone.wav"])
  },
)

test("zero-padded take labels and exact path priority survive pagination and tag changes", async (t) => {
  const { root, put } = fixture(t)
  put("A/voice-take03.mp3")
  put("B/voice-take03.mp3")
  put("A/voice-take30.mp3")
  put("A/voice-v04.wav")
  const { query } = run(t, root)
  assert.equal((await query("A/voice-take03.mp3")).items[0], "A/voice-take03.mp3")
  assert.deepEqual((await query("version 4")).items, ["A/voice-v04.wav"])
  const hints = { takes: ["take3"] }
  const first = await query("take3", { hints, order: "Folder", limit: 1 })
  assert.deepEqual(first.items, ["A/voice-take03.mp3"])
  assert.equal(first.total, 2)
  assert.deepEqual((await query("take3", { hints, order: "Folder", limit: 1, offset: 1 })).items, [
    "B/voice-take03.mp3",
  ])
  assert.equal((await query("tag:master")).total, 0)
  assert.equal((await query("tag:master", { tags: { "A/voice-v04.wav": ["master"] } })).total, 1)
})

const encoder = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find((p) => fs.existsSync(p))
test(
  "embedded title, tempo and key search is opt-in and invalidated when media changes",
  { skip: !encoder },
  async (t) => {
    const { root } = fixture(t)
    const { execFileSync } = require("node:child_process")
    const exportTrack = (tempo) =>
      execFileSync(encoder, [
        "-v",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=stereo",
        "-t",
        "1",
        "-metadata",
        "title=Winter Sky",
        "-metadata",
        "artist=Choir",
        "-metadata",
        "TKEY=Am",
        "-metadata",
        "TBPM=" + tempo,
        path.join(root, "demo.mp3"),
      ])
    exportTrack(125)
    const { query, read } = run(t, root)
    const filter = "choir sky bpm:120-140 key:Am"
    assert.equal((await query(filter)).total, 0)
    assert.equal((await query(filter, { metadata: true }, (p) => p.indexed === 1)).total, 1)
    exportTrack(145)
    await read((p) => p.indexed === 1 && !p.total)
    assert.equal((await query("bpm:145", { metadata: true })).total, 1)
  },
)
