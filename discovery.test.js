const test = require("node:test")
const assert = require("node:assert/strict")
const { host, tick } = require("./host.js")
async function index(server) {
  const requests = [],
    programs = []
  let output, exit
  const h = host(
    undefined,
    {
      Spawn(spec) {
        programs.push(spec.program)
        return {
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
          Kill() {},
          Write(s) {
            requests.push(JSON.parse(s))
          },
        }
      },
    },
    server,
  )
  await tick()
  const send = (p) => output("stdout", JSON.stringify(p))
  send({ ready: true })
  const result = (fields = {}) => {
    const id = requests.at(-1).id
    send({ id, items: [["S1.mp3", "today", 100]] })
    send({ id, total: 51, done: true, counts: { Audio: 51 }, ...fields })
  }
  result()
  return { h, send, result, requests, programs, exit }
}
test("Stop cancels an outstanding all-results play and retries use a new ID", async () => {
  const { h, requests, programs, send } = await index()
  await h.press("Play S1.mp3")
  const id = requests.at(-1).id
  assert.equal(requests.at(-1).limit, 0)
  h.commands.stop()
  send({ id, paths: ["S1.mp3"] })
  send({ id, done: true })
  assert.deepEqual(programs, ["/usr/bin/python3"])
  await h.press("Play S1.mp3")
  assert.notEqual(requests.at(-1).id, id)
  h.close()
  h.commands.toggle()
  assert.equal(programs.length, 1)
})
test("full queue includes paths beyond the visible page, preserves exact selection", async () => {
  const { h, requests, send } = await index()
  await h.press("Play S1.mp3")
  const { id, types } = requests.at(-1)
  assert.deepEqual(types, ["Audio"])
  send({ id, paths: Array.from({ length: 70 }, (_, i) => "S" + i + ".mp3") })
  send({ id, done: true })
  const data = h.values.get("music-/work")
  assert.equal(data.queue.length, 70)
  assert.equal(data.index, 1)
  h.close()
  h.commands.toggle()
  h.commands.next()
  assert.equal(h.values.get("music-/work").index, 1)
})
test("quoted paths, file URLs, markdown and multiword takes are inert search hints", async () => {
  const { h, requests } = await index()
  h.commands["find-media"](null, {
    sessionId: "s",
    text: '"Mix Room/A Take.wav" [clip](file:///work/A%20B.mp4) Take 3 and Version 4',
  })
  await tick()
  const q = requests.at(-1)
  assert.ok(q.hints.paths.includes("mix room/a take.wav"))
  assert.ok(q.hints.paths.includes("/work/a b.mp4"))
  assert.deepEqual(q.hints.takes, ["take3", "version4"])
  assert.equal(q.path, undefined)
})
test("scoped message results never become unrelated workspace files if the helper exits", async () => {
  const { h, exit } = await index()
  h.commands["find-media"](null, { sessionId: "s", text: '"tune.mp3"' })
  await tick()
  exit()
  await tick()
  assert.ok(!h.draw().includes("a.mp3"))
  assert.ok(h.draw().some((t) => String(t).includes("helper unavailable")))
})

function localServer(messages = []) {
  const handlers = {}
  return {
    IsLocal: () => true,
    OnEvent: (prefix) => ({ Connect: (fn) => (handlers[prefix] = fn) }),
    handlers,
    EncodeUri: encodeURIComponent,
    RequestAsync: async (method, path) => {
      assert.equal(method, "GET")
      return { ok: true, json: { data: path.includes("/message?") ? messages : [] } }
    },
  }
}
test("session diffs, generated assets and nearby edits stay separate", async () => {
  const server = localServer()
  const { h, requests, send } = await index(server)
  server.handlers["session.diff"]({
    directory: "/work",
    data: {
      sessionID: "s",
      diff: [
        { file: "new.wav", status: "added" },
        { file: "changed.mp3", status: "modified" },
        { file: "../bad.mp3", status: "added" },
      ],
    },
  })
  const emit = (source, environmentID, path) =>
    server.handlers["session.asset."]({
      data: { sessionID: "s", asset: { source, environmentID, sessionID: "s", path } },
    })
  emit("reply", "local", "/work/mentioned.mp3")
  emit("generated", "paired", "/work/remote.mp3")
  emit("generated", "local", "/work/generated.mp3")
  assert.deepEqual([...h.values.get("maestro-outputss")], ["/work/new.wav"])
  assert.deepEqual([...h.values.get("maestro-generateds")], ["/work/generated.mp3"])
  h.select("c1")
  await h.press("Discover")
  assert.deepEqual(requests.at(-1).only, ["/work/generated.mp3"])
  h.select("c2")
  await h.press("Discover")
  assert.deepEqual(requests.at(-1).only, ["/work/new.wav"])
})
test("reply footer handles multi-step tools, ignores reasoning and stops at next prompt", async () => {
  const server = localServer([
    { type: "assistant", content: [{ type: "text", text: "later.mp3" }] },
    { type: "user" },
    {
      id: "last",
      type: "assistant",
      content: [
        { type: "text", text: "[take](./group/Final%20Take.wav)" },
        { type: "reasoning", text: "ignore.mp3" },
      ],
    },
    {
      id: "first",
      type: "assistant",
      content: [
        {
          type: "tool",
          state: { status: "completed", content: [{ type: "text", text: "mix.mp3" }] },
        },
      ],
    },
  ])
  const { h, requests } = await index(server)
  h.commands["reply-media"](null, { sessionId: "s", messageId: "first", completed: true })
  await h.actions.get("Find media")()
  await tick()
  const hints = requests.at(-1).hints
  assert.ok(hints.paths.includes("group/final take.wav"))
  assert.ok(hints.names.includes("mix.mp3"))
  assert.ok(!hints.names.includes("later.mp3") && !hints.names.includes("ignore.mp3"))
})
test("remote projects never spawn a local index or media helper", async () => {
  const server = localServer()
  let calls = 0
  server.IsLocal = () => false
  const h = host(
    undefined,
    {
      Spawn() {
        calls++
      },
    },
    server,
  )
  await tick()
  h.commands.toggle()
  h.commands.next()
  assert.equal(calls, 0)
})

test("a final render after tab closure does not restart the folder worker", async () => {
  const { h, programs } = await index()
  h.close()
  h.services.Layout.PanelState = () => "closed"
  h.draw()
  await tick()
  assert.deepEqual(programs, ["/usr/bin/python3"])
})
