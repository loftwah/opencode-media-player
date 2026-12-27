// Loaded as inert Python source by the supervised process in init.js.
module.exports = `"""One supervised, in-memory media index per active location."""

import datetime
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
import unicodedata
from collections import Counter, namedtuple, OrderedDict
from urllib.parse import unquote

TOKEN = re.compile(r"[^\\W_]+")
FIELDS = re.compile(
    r"^(type|ext|tag|modified|added|duration|size|bpm|key|duplicate|collection):(.+)$", re.I
)
LABEL = re.compile(r"\\b(take|version|v|s) *(\\d+)\\b")
VARIANTS = re.compile(
    r"\\b(?:(?:take|version|v|s|mix|edit|render|export|master) *\\d+|final|master|mixdown|demo|preview|alternate|alt|copy)\\b"
)
COLLECTIONS = {
    "masters": r"masters?|mastered|final|mixdown",
    "renders": r"renders?|rendered|exports?",
    "artwork": r"artwork|covers?|posters?|thumbnails?|art",
    "samples": r"samples?|loops?|oneshots?|one shot|sfx",
    "stems": r"stems?|isolated|acapella|instrumental",
    "previews": r"previews?|drafts?|proxies|proxy|rough",
    "exports": r"exports?|outputs?|bounce[sd]?|mixdown|final|mastered|masters?",
    "alternates": r"(?:s|v|take|version|mix) *\\d+|alternate|alt|variants?",
    "generated": r"generated|output[s]?|renders?|generations?|exports?",
}
Row = namedtuple("Row", "rel base hay kind ext stamp size birth")
EMPTY = ("", None, None, "")
SKIP = {"node_modules", "venv", "__pycache__", "Library", "System", "Applications", "private"}
ROOT_DENY = {
    "/",
    "/System",
    "/Users",
    "/Applications",
    "/Library",
    "/Volumes",
    "/private",
    "/usr",
    "/etc",
    "/var",
    "/dev",
    "/bin",
    "/sbin",
}


def fold(value):
    return " ".join(TOKEN.findall(unicodedata.normalize("NFKC", value).casefold()))


def family(path):
    base = fold(os.path.splitext(os.path.basename(path))[0])
    return re.sub(r" \\d+$", "", " ".join(VARIANTS.sub(" ", base).split()))


def inside(path, root):
    return path == root or path.startswith(root + "/")


def inspect_path(value):
    if value.startswith("file://"):
        value = unquote(value[7:])
    path = os.path.abspath(os.path.expanduser(value))
    valid = not os.path.islink(path) and os.path.realpath(path) not in ROOT_DENY
    return path, valid and os.path.isdir(path), valid and os.path.isfile(path)


def since(value):
    today = datetime.date.today()
    if value == "today":
        day = today
    elif value == "week":
        day = today - datetime.timedelta(days=today.weekday())
    elif re.fullmatch(r"\\d{1,5}d", value):
        day = today - datetime.timedelta(days=int(value[:-1]))
    else:
        day = datetime.date.fromisoformat(value)
    return time.mktime(day.timetuple())


def numeric(value, field):
    m = re.fullmatch(r"([<>]=?|=)?(\\d+(?:\\.\\d+)?)(?:-(\\d+(?:\\.\\d+)?))?([a-z]*)", value)
    if not m:
        return lambda _: False
    op, low, high, unit = m.groups()
    units = {
        "size": {"b": 1, "kb": 1024, "mb": 1024**2, "gb": 1024**3},
        "duration": {"s": 1, "m": 60, "h": 3600},
        "bpm": {},
    }
    mul = units[field].get(unit) if unit else 1
    if not mul:
        return lambda _: False
    n = float(low) * mul
    if high:
        mx = float(high) * mul
        return lambda x: x is not None and n <= x <= mx
    return lambda x: x is not None and (
        x > n
        if op == ">"
        else x < n
        if op == "<"
        else x >= n
        if op == ">="
        else x <= n
        if op == "<="
        else x == n
    )


def typo(word):
    # One insertion, deletion, substitution or adjacent transposition.
    variants = {word[:i] + ".?" + word[i + 1 :] for i in range(len(word))}
    variants.update(word[:i] + "." + word[i:] for i in range(1, len(word)))
    variants.update(word[:i] + word[i : i + 2][::-1] + word[i + 2 :] for i in range(len(word) - 1))
    return re.compile(r"\\b(?:" + "|".join(variants) + r")\\b").fullmatch


def matcher(q, rows, root, meta):
    fields, words = {}, []
    for part in q.get("text", "")[:2048].casefold().split():
        m = FIELDS.match(part)
        if m:
            fields[m[1]] = m[2]
        else:
            words.extend(fold(part).split())
    words = list(dict.fromkeys(words))[:48]
    phrase = " ".join(words)
    exact_path = (
        unicodedata.normalize("NFC", q.get("text", "").strip().strip(chr(34) + chr(39)))
        .casefold()
        .removeprefix("./")
    )
    label_match = LABEL.fullmatch(phrase)
    if label_match:
        # Treat "Take 3", "take03" and their punctuation variants as one audition label.
        label_prefix, label_number = label_match.groups()
        label_names = "(?:v|version)" if label_prefix in ("version", "v") else label_prefix
        short_label = re.compile(
            r"\\b" + label_names + r" *0*" + (label_number.lstrip("0") or "0") + r"\\b"
        ).search
    root_words = set(fold(root).split()) if "/" in q.get("text", "") else set()
    edits = {w: typo(w) for w in words[:5] if w.isalpha() and 4 <= len(w) <= 24}
    cache = {}
    kinds = set(q.get("types", []))
    kind = fields.get("type", "").replace("images", "image")
    ext = fields.get("ext", q.get("ext", "")).lstrip(".")
    label, tags = q.get("label"), q.get("tags", {})
    tag = fields.get("tag")
    modified = since(fields["modified"]) if "modified" in fields else float("-inf")
    added = since(fields["added"]) if "added" in fields else float("-inf")
    tests = {k: numeric(v, k) for k, v in fields.items() if k in ("size", "duration", "bpm")}
    key = fields.get("key")
    collection = fields.get("collection")
    guessed = (
        re.compile(r"\\b(?:" + COLLECTIONS.get(collection, "(?!)") + r")\\b").search
        if collection
        else None
    )
    dup = fields.get("duplicate")
    if dup:
        group = (
            (lambda row: row.size)
            if dup == "size"
            else (lambda row: os.path.basename(row.rel).casefold())
        )
        freq = Counter(map(group, rows))
    related = q.get("related")
    if related:
        stem = family(related)
    only = set(q["only"]) if isinstance(q.get("only"), list) else None
    hints = q.get("hints")
    if hints:
        names = {unicodedata.normalize("NFC", x).casefold() for x in hints.get("names", [])}
        paths = {
            unicodedata.normalize("NFC", unquote(x))
            .casefold()
            .removeprefix("file://")
            .removeprefix("./")
            for x in hints.get("paths", [])
            if x
        }
        names.update(os.path.basename(x) for x in paths)
        # Screen nonmatching paths before tokenization.
        clues = set(hints.get("words", []))
        takes = set(hints.get("takes", []))
        prefixes = tuple(re.sub(r"\\d+$", "", x) for x in takes)
        if "version" in prefixes:
            prefixes += ("v",)
        if "v" in prefixes:
            prefixes += ("version",)
        take_pattern = (
            re.compile(r"\\b(?:" + "|".join(map(re.escape, prefixes)) + r") *\\d+\\b").search
            if prefixes
            else None
        )

    def rank(row):
        rel, base, hay, media, suffix, stamp, size, birth = row
        if kinds and media not in kinds or ext and ext != suffix:
            return
        if kind and kind != media.casefold().removesuffix("s"):
            return
        if stamp < modified or birth < added:
            return
        if guessed and not guessed(hay):
            return
        if dup and (freq[group(row)] < 2 or dup not in ("size", "name")):
            return
        if only is not None and rel not in only and os.path.join(root, rel) not in only:
            return
        if related:
            if stem and family(rel) != stem:
                return
            if not stem and os.path.dirname(os.path.join(root, rel)) != os.path.dirname(related):
                return
        score = 0
        if hints:
            filename = unicodedata.normalize("NFC", rel.rsplit("/", 1)[-1]).casefold() if names else ""
            exact = filename in names
            if not exact and (takes or names) and (not take_pattern or not take_pattern(hay)):
                return
            tokens = set(hay.split())
            for prefix, number in LABEL.findall(hay):
                tokens.add(prefix + number)
                number = number.lstrip("0") or "0"
                tokens.add(prefix + number)
                if prefix == "v":
                    tokens.add("version" + number)
                if prefix == "version":
                    tokens.add("v" + number)
            if phrase in takes and phrase not in tokens:
                return
            hit = not takes.isdisjoint(tokens)
            overlap = len(clues.intersection(tokens))
            if not exact and not hit and (takes or names or overlap < 2):
                return
            full = unicodedata.normalize("NFC", os.path.join(root, rel)).casefold() if exact else ""
            path_hit = full in paths or (
                exact and any(not p.startswith("/") and full.endswith("/" + p) for p in paths)
            )
            score = (0 if path_hit else 100 if exact else 200 if hit else 300) - min(overlap, 30)
        labels = tags.get(rel, []) if tags else ()
        if label and label not in labels or tag and not any(x.casefold() == tag for x in labels):
            return
        if phrase and hints and phrase in takes and not (key or tests):
            return score
        if tests or key or words and meta:
            summary, duration, bpm, tonic = meta.get(row, EMPTY)
            if key and key != tonic.casefold():
                return
            if "size" in tests and not tests["size"](size):
                return
            if "duration" in tests and not tests["duration"](duration):
                return
            if "bpm" in tests and not tests["bpm"](bpm):
                return
            if summary:
                hay += " " + fold(summary)
        if words:
            if labels:
                hay += " " + fold(" ".join(labels))
            if label_match and short_label(hay):
                return score if short_label(base) else score + 1
            if "/" in exact_path and unicodedata.normalize("NFC", rel).casefold() == exact_path:
                return score - 1
            for word in words:
                if word in hay or word in root_words and not rel.startswith("/"):
                    continue
                if word not in edits:
                    return
                match = edits[word]
                for token in base.split():
                    if abs(len(token) - len(word)) > 1:
                        continue
                    pair = word, token
                    if pair not in cache:
                        if len(cache) >= 16384:
                            cache.clear()
                        cache[pair] = bool(match(token))
                    if cache[pair]:
                        break
                else:
                    return
                score += 5
            if phrase != base and phrase != base + " " + suffix:
                score += 1 if all(w in base for w in words) else 2
        return score

    return rank


def search(q, rows, root, meta):
    rank = matcher(q, rows, root, meta)
    order = q.get("order", "Newest")
    stable = (
        order == "Newest"
        and not q.get("hints")
        and all(FIELDS.match(p) for p in q.get("text", "").split())
    )
    if stable:
        return [row for row in rows if rank(row) is not None]
    results = []
    for row in rows:
        score = rank(row)
        if score is not None:
            results.append((score, -row.stamp, row.rel, row))
    if order == "Name":
        results.sort(key=lambda x: (x[0], os.path.basename(x[2]).casefold(), x[2]))
    elif order == "Folder":
        results.sort(key=lambda x: (x[0], x[2].casefold()))
    elif order == "Largest":
        results.sort(key=lambda x: (x[0], -x[3].size, x[2]))
    else:
        results.sort()
    return [item[3] for item in results]


FFPROBE = next(
    (p for p in ("/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe") if os.access(p, os.X_OK)), None
)


def eligible(row):
    return row.kind == "Audio" or bool(FFPROBE and row.kind == "Video")


def probe(path):
    # Restrict inputs to local, regular media. No playlists or URL handlers.
    if not os.path.isfile(path) or os.path.islink(path):
        return EMPTY

    def output(args):
        return subprocess.check_output(
            args, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3
        ).decode("utf-8", "replace")

    if FFPROBE:
        tags = "title,artist,album,album_artist,genre,date,track,bpm,tbpm,tempo,tkey,initial_key,initialkey,key"
        data = json.loads(
            output(
                [
                    FFPROBE,
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-format_whitelist",
                    "mp3,flac,wav,aiff,caf,ogg,asf,aac,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg",
                    "-show_entries",
                    "format=duration:format_tags=" + tags + ":stream_tags=" + tags,
                    "-of",
                    "json",
                    path,
                ]
            )
        )
        fmt = data.get("format", {})
        values = {
            k.casefold(): v
            for obj in data.get("streams", []) + [fmt]
            for k, v in obj.get("tags", {}).items()
        }
        seconds = fmt.get("duration")
    else:
        source = output(["/usr/bin/afinfo", "-i", path])
        values = dict(re.findall(r'^ +([^:\\n]+?) +: "(.*?)"$', source, re.M))
        match = re.search(r"estimated duration: ([0-9.]+)", source)
        seconds = match[1] if match else None
    duration = float(seconds) if seconds else None
    bpm = values.get("bpm") or values.get("tbpm") or values.get("tempo", "")
    bpm = float(bpm) if re.fullmatch(r"\\d{1,4}(?:\\.\\d+)?", bpm) else None
    key = next(
        (
            values[k][:16]
            for k in ("tkey", "initial_key", "initialkey", "key", "key signature")
            if k in values
        ),
        "",
    )
    parts = [
        values[k][:100]
        for k in ("artist", "title", "album", "album_artist", "genre", "date", "track")
        if k in values
    ]
    if duration is not None:
        parts.append("%d:%02d" % (duration // 60, duration % 60))
    if bpm:
        parts.append("%g BPM" % bpm)
    if key:
        parts.append(key)
    return " ".join(" · ".join(dict.fromkeys(parts)).split()), duration, bpm, key


def watch(roots, changed, monitoring):
    """Use macOS directory events. The scanner validates every path again."""
    if sys.platform != "darwin":
        return False
    import ctypes as c

    lib = c.CDLL("/System/Library/Frameworks/CoreServices.framework/CoreServices")
    ptr, chars, u32, u64 = c.c_void_p, c.c_char_p, c.c_uint32, c.c_uint64

    def function(name, result, *args):
        fn = getattr(lib, name)
        fn.argtypes, fn.restype = args, result
        return fn

    callback = c.CFUNCTYPE(None, ptr, ptr, c.c_size_t, c.POINTER(chars), c.POINTER(u32), c.POINTER(u64))

    @callback
    def receive(stream, info, n, paths, flags, ids):
        for i in range(n):
            if flags[i] & 7:  # dropped or coalesced events require a subtree scan
                changed.put(None)
                return
            changed.put(os.fsdecode(paths[i]).rstrip("/"))

    string = function("CFStringCreateWithCString", ptr, ptr, chars, u32)
    entries = (ptr * len(roots))(*(string(None, os.fsencode(p), 0x08000100) for p in roots))
    array = function("CFArrayCreate", ptr, ptr, ptr, c.c_long, ptr)(None, entries, len(roots), None)
    create = function("FSEventStreamCreate", ptr, ptr, callback, ptr, ptr, u64, c.c_double, u32)
    stream = create(None, receive, None, array, 2**64 - 1, 0.35, 0)
    if not stream:
        return False
    loop = function("CFRunLoopGetCurrent", ptr)()
    mode = ptr.in_dll(lib, "kCFRunLoopDefaultMode")
    function("FSEventStreamScheduleWithRunLoop", None, ptr, ptr, ptr)(stream, loop, mode)
    if not function("FSEventStreamStart", c.c_bool, ptr)(stream):
        return False
    monitoring.set()
    function("CFRunLoopRun", None)()
    return False


def emit(**data):
    print(json.dumps(data, ensure_ascii=True, separators=(",", ":")), flush=True)


class Library:
    def __init__(self, root, recursive, formats, extras=()):
        self.root = os.path.normpath(root)
        self.formats, self.recursive = formats, recursive
        self.rows, self.folders, self.meta = {}, {}, {}
        self.errors = set()
        self.lock = threading.Lock()
        self.dirty, self.analyze = threading.Event(), threading.Event()
        self.monitoring = threading.Event()
        self.reindex = threading.Event()
        self.changes = queue.SimpleQueue()
        self.done = False
        self.sorted_rows = None
        self.cache = OrderedDict()
        self.cache_version = None
        self.roots = []
        for value in [self.root] + list(extras or ()):
            path = os.path.normpath(value)
            if not os.path.isabs(path) or os.path.realpath(path) in ROOT_DENY or os.path.islink(path):
                self.errors.add(path)
                continue
            if not any(path == p or recursive and inside(path, p) for p in self.roots):
                self.roots.append(path)
        # Canonical roots support macOS aliases such as /var -> /private/var.
        self.physical = {p: os.path.realpath(p) for p in self.roots}

    def allowed(self, path):
        for base, real in self.physical.items():
            if inside(path, base) and (self.recursive or path == base):
                tail = path[len(base) :]
                if os.path.realpath(path) == real + tail:
                    return True
        return False

    def drop(self, path):
        for child in self.folders.pop(path, ()):
            if child in self.folders:
                self.drop(child)
            else:
                self.meta.pop(self.rows.pop(child, None), None)
        self.errors.discard(path)

    def scan(self, stack, deep=False):
        while stack:
            path = stack.pop()
            if not self.allowed(path):
                continue
            seen = set()
            pending = []
            previous = self.folders.get(path, set())
            try:
                with os.scandir(path) as entries:
                    for e in entries:
                        if e.name.startswith(".") or e.is_symlink():
                            continue
                        if e.is_dir(follow_symlinks=False):
                            if (
                                self.recursive
                                and e.name not in SKIP
                                and not e.name.lower().endswith((".app", ".bundle", ".framework"))
                            ):
                                seen.add(e.path)
                                if deep or e.path not in self.folders:
                                    stack.append(e.path)
                            continue
                        ext = e.name.rpartition(".")[2].casefold()
                        media = self.formats.get(ext)
                        if not media or not e.is_file(follow_symlinks=False):
                            continue
                        try:
                            st = e.stat(follow_symlinks=False)
                        except OSError:
                            self.errors.add(e.path)
                            continue
                        self.errors.discard(e.path)
                        seen.add(e.path)
                        old = self.rows.get(e.path)
                        if old and old.stamp == st.st_mtime and old.size == st.st_size:
                            continue
                        rel = e.path[len(self.root) + 1 :] if inside(e.path, self.root) else e.path
                        row = Row(
                            rel,
                            fold(e.name.rsplit(".", 1)[0]),
                            fold(rel),
                            media,
                            ext,
                            st.st_mtime,
                            st.st_size,
                            getattr(st, "st_birthtime", st.st_ctime),
                        )
                        pending.append((e.path, row))
                        if len(pending) >= 2048:
                            self.commit(pending)
                            pending = []
                self.errors.discard(path)
            except OSError:
                self.errors.add(path)
            self.commit(pending)
            with self.lock:
                for missing in previous - seen:
                    if missing in self.folders:
                        self.drop(missing)
                    else:
                        self.meta.pop(self.rows.pop(missing, None), None)
                    self.sorted_rows = None
                    self.dirty.set()
                self.folders[path] = seen

    def commit(self, pending):
        if not pending:
            return
        with self.lock:
            self.sorted_rows = None
            for path, row in pending:
                self.meta.pop(self.rows.get(path), None)
                self.rows[path] = row
        self.reindex.set()
        self.dirty.set()

    def monitor(self):
        try:
            watch(list(self.physical.values()), self.changes, self.monitoring)
        except (AttributeError, OSError, ValueError):
            pass
        self.monitoring.set()
        # Non-Mac tests and systems without events: rotate a bounded folder batch.
        offset = 0
        while True:
            time.sleep(3)
            with self.lock:
                paths = list(self.folders)
            for path in paths[offset : offset + 200]:
                self.changes.put(os.path.realpath(path))
            offset = offset + 200 if offset + 200 < len(paths) else 0

    def populate(self):
        if self.roots:
            threading.Thread(target=self.monitor, daemon=True).start()
            self.monitoring.wait(timeout=1)
        self.scan(self.roots.copy(), True)
        self.done = True
        self.dirty.set()
        while True:
            changed = {self.changes.get()}
            time.sleep(0.15)
            while not self.changes.empty():
                changed.add(self.changes.get())
            if None in changed:
                self.scan(self.roots.copy(), True)
                continue
            paths = set()
            for path in changed:
                for base, real in self.physical.items():
                    if inside(path, real):
                        target = base + path[len(real) :]
                        if target in self.folders:
                            paths.add(target)
                        parent = os.path.dirname(target)
                        if parent in self.folders and (
                            target not in self.folders or not os.path.isdir(target)
                        ):
                            paths.add(parent)
            self.scan(list(paths))

    def metadata(self):
        while True:
            self.analyze.wait()
            self.reindex.clear()
            with self.lock:
                work = [(p, r) for p, r in self.rows.items() if eligible(r) and r not in self.meta]
            if not work:
                self.reindex.wait()
                continue
            work.sort(key=lambda pair: -pair[1].stamp)
            for path, row in work:
                if not self.analyze.is_set():
                    break
                if not self.allowed(os.path.dirname(path)):
                    time.sleep(0.1)
                    continue
                try:
                    info = probe(path)
                except (ValueError, TypeError, OSError, subprocess.SubprocessError, OverflowError):
                    info = EMPTY
                with self.lock:
                    if self.rows.get(path) == row:
                        self.meta[row] = info
                        self.dirty.set()
                time.sleep(0.025)

    def respond(self, q, inbox):
        if q.get("limit", 50):
            self.dirty.clear()
        with self.lock:
            done = self.done
            if self.sorted_rows is None:
                # Cache stable newest-first ordering across incremental filter changes.
                self.sorted_rows = sorted(self.rows.values(), key=lambda r: r.stamp, reverse=True)
                self.counts = Counter(r.kind for r in self.sorted_rows)
                self.eligible_count = sum(1 for r in self.sorted_rows if eligible(r))
                self.cache.clear()
            rows = self.sorted_rows
            indexed = len(self.meta)
            version = (indexed, datetime.date.today())
            if self.cache_version != version:
                self.cache.clear()
                self.cache_version = version
            key = json.dumps({k: v for k, v in q.items() if k not in ("offset", "limit", "id")})
            results = self.cache.pop(key, None)
            meta = self.meta.copy() if results is None else self.meta
        if results is None:
            try:
                results = search(q, rows, self.root, meta)
            except (ValueError, OverflowError, OSError):
                results = []
        # Reuse ranked rows for paging, returning to prior searches and full queues.
        # Changes to filenames, tags, metadata, dates and scopes invalidate these views.
        if len(key) <= 16384 and len(results) <= 250000:
            self.cache[key] = results
            while len(self.cache) > 16 or sum(map(len, self.cache.values())) > 250000:
                self.cache.popitem(last=False)
        offset = max(0, q.get("offset", 0))
        limit = q.get("limit", 50)
        top = results[offset : offset + limit] if limit else results
        for i in range(0, len(top), 16):
            if i == 0 and limit and not inbox.empty():
                self.dirty.set()
                return
            chunk = top[i : i + 16]
            if not limit:
                emit(id=q["id"], paths=[x.rel for x in chunk])
            else:
                emit(
                    id=q["id"],
                    items=[
                        [
                            r.rel,
                            time.strftime("%d %b %H:%M", time.localtime(r.stamp)),
                            r.size,
                            meta.get(r, EMPTY)[0],
                            r.stamp,
                        ]
                        for r in chunk
                    ],
                )
        emit(
            id=q["id"],
            total=len(results),
            counts=self.counts,
            done=done,
            errors=len(self.errors),
            indexed=indexed,
            eligible=self.eligible_count if q.get("metadata") else 0,
        )


def run():
    library = Library(*json.loads(sys.argv[1]))
    inbox = queue.SimpleQueue()

    def read():
        for line in sys.stdin:
            try:
                inbox.put(json.loads(line))
            except ValueError:
                continue
        inbox.put(None)

    for fn in (read, library.populate, library.metadata):
        threading.Thread(target=fn, daemon=True).start()
    emit(ready=True)
    sent_done = False
    active = pending = None
    last = 0
    while True:
        try:
            q = inbox.get(timeout=0.1)
        except queue.Empty:
            if pending and library.done:
                library.respond(pending, inbox)
                pending = None
            if (
                active
                and library.dirty.is_set()
                and (library.done and not sent_done or time.monotonic() - last > 0.6)
            ):
                sent_done = library.done
                library.respond(active, inbox)
                last = time.monotonic()
            continue
        if q is None:
            return
        if "path" in q:
            try:
                result = inspect_path(q["path"])
            except (ValueError, OSError):
                result = [q["path"], False, False]
            emit(path=result, id=q["id"])
        elif q.get("limit") == 0:
            if library.done:
                library.respond(q, inbox)
            else:
                pending = q
        else:
            active = q
            if q.get("metadata"):
                library.analyze.set()
            else:
                library.analyze.clear()
            sent_done = library.done
            library.respond(q, inbox)
            last = time.monotonic()


if __name__ == "__main__":
    run()
`
