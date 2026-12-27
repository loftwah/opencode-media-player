const test = require("node:test")
const assert = require("node:assert/strict")
const vm = require("node:vm")
const source = require("node:fs").readFileSync("gui/init.js", "utf8")

function host() {
  const calls = [], pending = [], actions = new Map()
  let panel, command, picked, query = ""
  const ui = new Proxy({}, { get: () => (p, children) => {
    if (p.onPress) actions.set(p.label || p.text, p.onPress)
    return typeof p === "string" ? p : children
  }})
  const ctx = {
    AddPanel(p) { panel = p }, AddCommand(c) { command = c },
    CreateSignal: () => ({Fire(){}, Version: () => 0}),
    CreateEditor: () => ({Changed:{Connect(){}}, Text:()=>query, SetText:t=>query=t}),
    services: {
      Sessions: {Routed:()=>({id:"s"})}, Layout:{OpenPanel:id=>calls.push(id)},
      Workspace: {
        SearchFilesAsync:async()=>["a.mp3","folder/B.MP3","fake.mp3.txt"],
        PickFileAsync:async()=>picked,
        Relative:(p,root)=>p.startsWith(root+"/") ? p.slice(root.length+1) : null
      },
      Toast:{Error:title=>calls.push(title)},
      Audio: {
        Stop:()=>calls.push("stop"), Pause:()=>calls.push("pause"), Resume:()=>calls.push("resume"),
        PlayFileAsync:path=>{calls.push(path);return new Promise(resolve=>pending.push(resolve))}
      }
    }
  }
  vm.runInNewContext(source,{module:{},task:{defer:queueMicrotask},require:id=>id.endsWith("/ui")?ui:{defineWindow:fn=>fn(ctx)}})
  function draw(directory="/work") {
    actions.clear()
    return panel.render({Memo:(k,v,f)=>f()},{directory}).flat(Infinity)
  }
  draw()
  return {draw,calls,pending,actions,command,pick:p=>{picked=[p];return actions.get("Open MP3")()}}
}
const tick = ()=>new Promise(resolve=>setImmediate(resolve))
test("command, file filtering, playback and stale completion",async()=>{
  const h=host()
  h.command.run()
  await tick()
  h.draw()
  assert.equal(h.actions.has("Play fake.mp3.txt"),false)
  for (const k of ["Play a.mp3","Pause","Resume","Play folder/B.MP3"]) {
    h.actions.get(k)()
    h.draw()
  }
  assert.deepEqual(h.calls,["player","stop","a.mp3","pause","resume","stop","folder/B.MP3"])
  h.pending[0](false)
  await tick()
  assert.ok(h.draw().includes("Playing"))
  h.actions.get("Stop")()
  h.pending[1](true)
  await tick()
  assert.ok(h.draw().includes("Stopped"))
})
test("picker confines paths and handles completion and replay",async()=>{
  const h=host()
  await h.pick("/work/a.mp3")
  await h.pick("/other/b.mp3")
  assert.deepEqual(h.calls,["stop","a.mp3","Outside this workspace"])
  h.pending[0](true)
  await tick()
  assert.ok(h.draw().includes("Finished"))
  h.actions.get("Replay")()
  assert.equal(h.calls.at(-1),"a.mp3")
  h.draw("/other")
  assert.equal(h.calls.at(-1),"stop")
  assert.ok(!h.actions.has("Replay"))
})
