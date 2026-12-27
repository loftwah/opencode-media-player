// M3U files are data. Never launch a playlist in a player that could fetch a URL.
// Limit imports to local, regular files and reject paths through symbolic links.
const readPlaylist = `import json, os, re, sys
source=sys.argv[1]
extensions=set(json.loads(sys.argv[2]))
def regular(path):
    if path.startswith(("//","/net/","/Network/")): return False
    if any(x.startswith(".") for x in path.split("/")): return False
    if sys.platform=="darwin" and path.startswith("/tmp/"): path="/private"+path
    return os.path.realpath(path)==path and os.path.isfile(path)
if not source.lower().endswith((".m3u",".m3u8")) or not regular(source):
    sys.exit(1)
with open(source, "rb") as f:
    data=f.read(4194305)
if len(data)>4194304: sys.exit(1)
tracks=[]
skipped=0
for line in data.decode("utf-8-sig").splitlines():
    if not line.strip() or line.startswith("#"): continue
    if re.match(r"^([a-zA-Z][a-zA-Z+0-9.-]*:|//)",line) or chr(0) in line:
        skipped+=1
        continue
    path=os.path.abspath(os.path.join(os.path.dirname(source),line))
    if path.rpartition(".")[2].lower() not in extensions or not regular(path):
        skipped+=1
        continue
    tracks.append(path)
print(json.dumps([tracks,skipped]))
`

function m3u(paths) {
  if (
    paths.some(
      (p) =>
        !p.startsWith("/") || /[\r\n\u0000\u000b\u000c\u001c-\u001e\u0085\u2028\u2029]/.test(p),
    )
  )
    return null
  return "#EXTM3U\n" + paths.join("\n") + "\n"
}

function relativeTo(path, base) {
  const left = base.split("/").filter(Boolean)
  const right = path.split("/").filter(Boolean)
  let i = 0
  while (i < left.length && left[i] === right[i]) i++
  return "../".repeat(left.length - i) + right.slice(i).join("/")
}

// The current queue position identifies an occurrence, even for repeated paths.
function moved(queue, index, from, to) {
  const items = queue.slice()
  items.splice(to, 0, items.splice(from, 1)[0])
  if (index === from) index = to
  else if (from < index && index <= to) index--
  else if (to <= index && index < from) index++
  return { items, index }
}

function collections(api) {
  const { Store, Workspace, Toast } = api.services
  const { absolute, localPath, supported, redraw, addMany, restore, tags, search, formats } = api
  let lists, reviews, selected, counts

  function reset(project) {
    selected = new Set()
    lists = Store.Value("playlists-" + project, [])
    reviews = Store.Value("reviews-" + project, {})
    counts = Store.Value("plays-" + project, {})
  }

  function record(path) {
    const p = absolute(path)
    const all = counts.Get()
    counts.Set({ ...all, [p]: (all[p] || 0) + 1 })
  }

  function toggle(path) {
    if (selected.has(path)) selected.delete(path)
    else selected.add(path)
    redraw()
  }

  function info(path) {
    return reviews.Get()[absolute(path)] || {}
  }

  function label(path) {
    const item = info(path)
    return (
      (selected.has(path) ? "  ✓ Selected" : "") +
      (item.best ? "  ◆ Pick" : "") +
      (item.stars ? "  " + "★".repeat(item.stars) : "") +
      (item.category ? "  " + item.category : "") +
      (item.note ? "  ·  " + item.note : "")
    )
  }

  function set(path, changes) {
    const p = absolute(path)
    reviews.Set({ ...reviews.Get(), [p]: { ...info(path), ...changes } })
    redraw()
  }

  async function edit(path, kind) {
    const session = reviews
    const value = await api.services.Dialog.PromptAsync({
      title: (kind === "note" ? "Notes" : "Category") + " for " + path.split("/").pop(),
      body: "Saved in this project. Leave blank to remove.",
      initial: info(path)[kind] || "",
    })
    if (session === reviews && typeof value === "string")
      set(path, { [kind]: value.trim().slice(0, 2000) })
  }

  async function batchTag(paths) {
    const session = reviews
    const input = await api.services.Dialog.PromptAsync({
      title: "Add tags to " + paths.length + " files",
      body: "Separate tags with commas. Existing tags stay in place.",
      placeholder: "drums, stems",
    })
    if (session !== reviews || !input) return
    const additions = input
      .toLowerCase()
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)
    if (!additions.length) return
    const all = { ...tags.Get() }
    for (const path of paths) {
      const p = absolute(path)
      all[p] = [...new Set([...(all[p] || []), ...additions])]
    }
    tags.Set(all)
    search()
  }

  async function saveList(paths, suggested = "", rename = -1) {
    if (!paths.length) return
    const session = lists
    const result = await api.services.Dialog.PromptAsync({
      title: rename < 0 ? "Save " + paths.length + " to a playlist" : "Rename or move playlist",
      body: "Use a slash to group playlists in folders.",
      placeholder: "EP / Shortlist",
      initial: suggested,
    })
    if (!result || session !== lists) return
    const title = result
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" / ")
    if (!title) return
    if (title.length > 160 || title.split(" / ").length > 5)
      return Toast.Error("Choose a shorter name", "Use up to 160 characters and four folders.")
    const data = lists.Get().slice()
    const match = data.findIndex((entry) => entry.title === title)
    if (match >= 0 && rename >= 0 && rename !== match)
      return Toast.Error("Playlist name in use", "Choose a different name.")
    if (match >= 0 && rename < 0) {
      const ok = await api.services.Dialog.ConfirmAsync({
        title: "Replace " + title + "?",
        body: "Only the playlist changes. The original files stay in place.",
        confirmLabel: "Replace playlist",
      })
      if (!ok || session !== lists) return
    }
    const at = rename >= 0 ? rename : match >= 0 ? match : data.length
    data[at] = { title, paths: paths.slice() }
    lists.Set(data)
    Toast.Success("Saved " + title, paths.length + " files")
  }

  async function append(paths) {
    const session = lists
    const entries = lists.Get()
    if (!entries.length) return saveList(paths)
    const choice = await api.services.Dialog.SelectAsync({
      title: "Add to playlist",
      options: [
        { value: "new", label: "New playlist…" },
        ...entries.map((entry, i) => ({ value: String(i), label: entry.title })),
      ],
    })
    if (!choice || session !== lists) return
    if (choice === "new") return saveList(paths)
    const data = lists.Get().slice()
    const i = Number(choice)
    if (!data[i] || data[i].title !== entries[i].title) return
    data[i] = { ...data[i], paths: data[i].paths.concat(paths) }
    lists.Set(data)
    Toast.Success("Added to " + data[i].title, paths.length + " files")
  }

  async function exportList(paths, title) {
    const text = m3u(paths.map(absolute))
    if (!text) return Toast.Error("Can’t export playlist", "A path contains a line break.")
    const type = await api.services.Dialog.SelectAsync({
      title: "Export playlist with full file paths",
      options: [
        { value: "m3u8", label: "M3U8 · UTF-8" },
        { value: "m3u", label: "M3U · UTF-8" },
      ],
    })
    if (!type) return
    const file =
      title
        .split(" / ")
        .pop()
        .replace(/[:\u0000-\u001f]/g, "-") +
      "." +
      type
    try {
      if (await Workspace.SaveFileAsAsync(file, text)) Toast.Success("Playlist exported")
    } catch {
      Toast.Error("Couldn’t save playlist", "Try a writable folder.")
    }
  }

  async function importList() {
    const session = lists
    const files = await Workspace.PickFileAsync({
      title: "Import local playlist",
      extensions: ["m3u", "m3u8"],
    })
    if (!files || !files.length || session !== lists) return
    try {
      const output = await api.services.Process.RunAsync({
        program: "/usr/bin/python3",
        args: ["-I", "-c", readPlaylist, files[0], JSON.stringify(Object.keys(formats))],
        timeout: 15,
      })
      if (session !== lists) return
      if (!output.ok) throw new Error()
      const [paths, skipped] = JSON.parse(output.stdout)
      const items = paths.filter(supported).map(localPath)
      if (!items.length)
        return Toast.Error("No playable entries", "Check local paths and file permissions.")
      if (skipped)
        Toast.Info("Skipped " + skipped + " entries", "Only available local media can be imported.")
      await saveList(
        items,
        files[0]
          .split("/")
          .pop()
          .replace(/\.m3u8?$/i, ""),
      )
    } catch {
      Toast.Error("Couldn’t read playlist", "Choose a UTF-8 M3U or M3U8 file up to 4 MiB.")
    }
  }

  function listEntries(entries) {
    const result = []
    entries.forEach(({ title, paths }, i) => {
      const parts = title.split(" / ")
      const leaf = parts.pop()
      let level = result
      for (const part of parts) {
        let group = level.find((item) => item.title === part && !item.id)
        if (!group) {
          group = { title: part, children: [] }
          level.push(group)
        }
        level = group.children
      }
      level.push({
        id: "list" + i,
        title: leaf,
        detail: String(paths.length),
        children: [
          { id: "load:" + i, title: "Load into queue" },
          { id: "add:" + i, title: "Add to queue" },
          { id: "export:" + i, title: "Export…" },
          { id: "rename:" + i, title: "Rename or move…" },
          { id: "delete:" + i, title: "Delete playlist…" },
        ],
      })
    })
    return result
  }

  async function open(queue, undoCount) {
    const session = lists
    const entries = lists.Get()
    const selection = [...selected]
    const all = reviews.Get()
    const paths = Object.keys(all)
    const plays = counts.Get()
    /** @type {[string, string[]][]} */
    const groups = [
      ["Preferred takes", paths.filter((p) => all[p].best)],
      [
        "Highest rated",
        paths.filter((p) => all[p].stars).sort((a, b) => all[b].stars - all[a].stars),
      ],
      ["Most played", Object.keys(plays).sort((a, b) => plays[b] - plays[a])],
    ]
    const categories = new Map()
    for (const p of paths) {
      const category = all[p].category
      if (!category) continue
      if (!categories.has(category)) categories.set(category, [])
      categories.get(category).push(p)
    }
    for (const [key, items] of categories) groups.push(["Category · " + key, items])
    const act = await api.menu("Playlists", [
      ...listEntries(entries),
      { id: "save", title: "Save queue as playlist…", enabled: !!queue.length },
      { id: "import", title: "Import M3U or M3U8…" },
      { id: "export", title: "Export queue…", enabled: !!queue.length },
      { id: "undo", title: "Undo queue change", enabled: !!undoCount, detail: String(undoCount) },
      {
        title: "Load into queue",
        children: groups.map(([title, items], i) => ({
          id: "group:" + i,
          title,
          detail: String(items.length),
          enabled: !!items.length,
        })),
      },
      { id: "results", title: "Add all results to queue" },
      { id: "select", title: "Select all results" },
      ...(selection.length
        ? [
            {
              title: selection.length + " selected",
              children: [
                { id: "tag", title: "Add tags…" },
                { id: "append", title: "Add to playlist…" },
                { id: "queue", title: "Add to queue" },
                { id: "cancel", title: "Clear selection" },
              ],
            },
          ]
        : []),
      { id: "history", title: "Clear play history…" },
    ])
    if (!act || session !== lists) return
    if (act === "save") return saveList(queue)
    if (act === "import") return importList()
    if (act === "export") return exportList(queue, "Maestro")
    if (act === "undo") return api.undo()
    if (act === "select" || act === "results")
      return api.withResults((items) => {
        if (session !== lists) return
        if (act === "results") addMany(items)
        else {
          selected = new Set(items)
          redraw()
        }
      })
    if (act === "tag") return batchTag(selection)
    if (act === "append") return append(selection)
    if (act === "queue") return addMany(selection)
    if (act === "cancel") {
      selected.clear()
      redraw()
      return
    }
    if (act === "history") {
      if (
        (await api.services.Dialog.ConfirmAsync({
          title: "Clear project play history?",
          body: "This clears Recent and play counts.",
        })) &&
        session === lists
      ) {
        counts.Set({})
        api.clearRecent()
      }
      return
    }
    const [action, at] = act.split(":")
    const i = Number(at)
    if (action === "group") return restore(groups[i][1].filter(supported).map(localPath))
    const entry = entries[i]
    if (!entry) return
    if (action === "load") restore(entry.paths)
    if (action === "add") addMany(entry.paths)
    if (action === "export") return exportList(entry.paths, entry.title)
    if (action === "rename") return saveList(entry.paths, entry.title, i)
    if (
      action === "delete" &&
      (await api.services.Dialog.ConfirmAsync({
        title: "Delete " + entry.title + "?",
        body: "Your media files stay in place.",
        confirmLabel: "Delete playlist",
        destructive: true,
      })) &&
      session === lists
    )
      lists.Set(entries.filter((_, index) => index !== i))
  }

  return {
    reset,
    toggle,
    info,
    label,
    edit,
    set,
    record,
    append,
    open,
    clearProject() {
      lists.Set([])
      reviews.Set({})
      counts.Set({})
      selected.clear()
    },
    clearCounts: () => counts.Set({}),
    selected: (p) => selected.has(p),
    plays: (p) => counts.Get()[absolute(p)] || 0,
  }
}

// A fixed helper keeps Finder and Preview available for user-chosen external files.
// Never let a symlink or a directory disguised as media select an application.
const openLocal = `import os, sys
target,mode=sys.argv[1:]
if sys.platform=="darwin" and target.startswith("/tmp/"): target="/private"+target
if os.path.realpath(target)!=target: sys.exit(1)
args=["/usr/bin/open"]
if mode=="directory":
    if not os.path.isdir(target): sys.exit(1)
    args+=["-a","Finder"]
elif not os.path.isfile(target): sys.exit(1)
elif mode=="preview": args+=["-a","Preview"]
os.execv(args[0], args+[target])
`

module.exports = { openLocal, collections, moved, relativeTo, m3u, readPlaylist }
