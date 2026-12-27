const { test } = require("node:test")
const assert = require("node:assert/strict")
const { host, tick } = require("./host.js")
const { spawnSync } = require("node:child_process")
const { mkdtempSync, writeFileSync, symlinkSync, rmSync } = require("node:fs")
const { tmpdir } = require("node:os")
const { join } = require("node:path")
const bridge = require("./gui/bridge.js")

function transport() {
  const instances = []
  const player = host(undefined, {
    Spawn(spec) {
      if (spec.program === "/usr/bin/python3") throw new Error("Use workspace list")
      let output, exit
      const handle = {
        spec,
        writes: [],
        killed: false,
        Write(line) {
          this.writes.push(line.trim())
        },
        Kill() {
          this.killed = true
        },
        Output: {
          Connect(fn) {
            output = fn
          },
        },
        Exited: {
          Connect(fn) {
            exit = fn
          },
        },
        packet(s) {
          output("stdout", s)
        },
        end(code) {
          exit({ code })
        },
      }
      instances.push(handle)
      return handle
    },
  })
  return { player, instances }
}
test("one persistent native session handles rate, pause, seek, mute, repeat region and resume position", async () => {
  const { player: h, instances } = transport()
  await tick()
  await h.pick(["/outside/Café ☀.mp3"])
  const a = instances[0]
  assert.equal(a.spec.env.MAESTRO_FILE, "/outside/Café ☀.mp3")
  a.packet("duration 32 0 42\ntime 5")
  await h.press("Pause")
  await h.press("Seek", { phase: "move", fx: 0.2 })
  assert.equal(a.writes.at(-1), "pause")
  await h.press("Seek", { phase: "up", fx: 0.25 })
  await h.press("Resume")
  await h.press("Mute")
  h.select("rate1.25")
  await h.press("Playback options")
  h.select("a")
  await h.press("Playback options")
  a.packet("time 12")
  h.select("b")
  await h.press("Playback options")
  assert.deepEqual(a.writes, [
    "pause",
    "seek 8",
    "resume",
    "volume 0",
    "rate 1.25",
    "loop 8 0",
    "loop 8 12",
    "seek 8",
  ])
  assert.equal(instances.length, 1)
  h.commands.stop()
  assert.ok(a.killed)
  h.select("resume")
  await h.press("Playback options")
  assert.equal(instances[1].spec.env.MAESTRO_OFFSET, "8")
  h.close()
  assert.ok(instances[1].killed)
})
test("closing, changing project and rapid switching ignore late output and terminate helpers", async () => {
  const { player: h, instances } = transport()
  await tick()
  await h.pick(["/work/00.flac", "/work/01.mp3", "/work/02.wav"])
  h.commands.next()
  instances[0].packet("duration 87 0 key\nended")
  instances[0].end(0)
  assert.equal(instances.length, 2)
  assert.ok(instances[0].killed)
  assert.ok(h.draw().some((s) => String(s).includes("Loading")))
  instances[1].packet("duration 15 0 key")
  h.draw("/other")
  assert.ok(instances[1].killed)
  instances[1].end(1)
  assert.equal(h.pending.length, 0)
  await h.pick(["/other/z.mid"])
  assert.equal(instances[2].spec.program, "/usr/bin/qlmanage")
  h.close()
  assert.ok(instances.every((x) => x.killed))
})
test("cached waveform is keyed by path and the Swift file version, failed external tracks advance", async () => {
  const { player: h, instances } = transport()
  await tick()
  await h.pick(["/outside/broken.flac", "/outside/test.wav"])
  instances[0].end(1)
  instances[1].packet("duration 30 0 key\nwave key " + Array(80).fill("10").join(" "))
  await h.pick(["/outside/test.wav"])
  assert.equal(instances[2].spec.env.MAESTRO_WAVE, "key")
  instances[2].packet("duration 40 0 changed\nwave changed " + Array(80).fill("42").join(" "))
  await h.pick(["/outside/test.wav"])
  assert.equal(instances[3].spec.env.MAESTRO_WAVE, "changed")
  h.close()
})
test("embedded video seek, pause, resume and release use one Rune handle", async () => {
  const { player: h } = transport()
  await tick()
  const calls = []
  h.services.Video = {
    Open: (p) => {
      calls.push(p)
      return 33
    },
    State: () => ({ playing: true, time: 0, duration: 120 }),
    Seek: (id, t) => calls.push([id, t]),
    Pause: (id) => calls.push("pause" + id),
    Play: (id) => calls.push("play" + id),
    Release: (id) => calls.push("release" + id),
  }
  await h.pick(["/work/test.mp4"])
  await h.press("Seek", { phase: "up", fx: 0.5 })
  await h.press("Pause")
  await h.press("Resume")
  h.close()
  assert.deepEqual(calls, ["test.mp4", [33, 60], "pause33", "play33", "release33"])
  assert.equal(h.timers.size, 0)
})
test("metadata helper reports file properties without following symlinks, even on corrupt input", (t) => {
  const root = mkdtempSync(join(tmpdir(), "maestro-info-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, "Ω $().mp3")
  writeFileSync(file, "bad")
  symlinkSync(file, file + ".link")
  const inspect = (p) =>
    spawnSync("python3", ["-I", "-c", bridge.thumbnail, p, "Audio"], { encoding: "utf8" })
  assert.equal(JSON.parse(inspect(file).stdout).fields.Bytes, "3")
  assert.notEqual(inspect(file + ".link").status, 0)
  assert.notEqual(inspect(file + ".absent").status, 0)
})

test(
  "macOS Swift helper reads a real silent WAV, reports zero peaks and exits on stdin closure",
  {
    skip: process.platform !== "darwin",
  },
  (t) => {
    const { spawn } = require("node:child_process")
    const folder = mkdtempSync(join(tmpdir(), "maestro-native-"))
    t.after(() => rmSync(folder, { recursive: true, force: true }))
    const file = join(folder, "Écho #1.wav")
    const audio = Buffer.alloc(44 + 44100 * 2 * 10)
    audio.write("RIFF")
    audio.writeUInt32LE(audio.length - 8, 4)
    audio.write("WAVEfmt ", 8)
    audio.writeUInt32LE(16, 16)
    audio.writeUInt16LE(1, 20)
    audio.writeUInt16LE(1, 22)
    audio.writeUInt32LE(44100, 24)
    audio.writeUInt32LE(88200, 28)
    audio.writeUInt16LE(2, 32)
    audio.writeUInt16LE(16, 34)
    audio.write("data", 36)
    audio.writeUInt32LE(audio.length - 44, 40)
    writeFileSync(file, audio)
    return new Promise((resolve, reject) => {
      const child = spawn("/usr/bin/swift", ["-e", bridge.audio], {
        env: { ...process.env, MAESTRO_FILE: file, MAESTRO_VOLUME: "0", MAESTRO_OFFSET: "1" },
        timeout: 30000,
      })
      let output = "",
        errors = "",
        sent = false
      child.on("error", reject)
      child.stderr.on("data", (data) => {
        errors += data
      })
      child.stdout.on("data", (data) => {
        output += data
        if (!sent && output.includes("wave ")) {
          sent = true
          child.stdin.end()
        }
      })
      child.on("close", (code) => {
        try {
          assert.equal(code, 0, errors || output)
          assert.match(output, /duration 10\.0 1\.0 /)
          assert.match(output, /wave [^ ]+( 0){80}\n/)
          assert.doesNotMatch(output, /ended/)
          resolve()
        } catch (error) {
          reject(error)
        }
      })
    })
  },
)
