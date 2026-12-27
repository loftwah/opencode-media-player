// Fixed local helpers. Paths are data, never executable source.
module.exports = {
  indexer: `"""Local file index for a single folder. No cache files or network requests."""
import json, os, sys, threading, time, re, unicodedata

def fold(value):
    return " ".join(re.findall(r"[^\\W_]+", unicodedata.normalize("NFKC", value).casefold()))

def emit(**data):
    print(json.dumps(data,ensure_ascii=True,separators=(',',':')),flush=True)

def inspect_path(value):
    if value.startswith("file://"):
        from urllib.parse import unquote
        value=unquote(value[7:])
    path=os.path.abspath(os.path.expanduser(value))
    return path,os.path.isdir(path),os.path.isfile(path)

def run():
    root,recursive,formats=json.loads(sys.argv[1])
    rows=[]
    errors=0
    ready=threading.Event()
    send=threading.Lock()
    request={}
    def respond():
        with send:
            if not request: return
            q=request
            words=fold(q["text"]).split()
            kinds=set(q["types"])
            ext=q["ext"]
            tags=q["tags"]
            label=q["label"]
            order=q["order"]
            hints=q.get("hints")
            takes=set(hints["takes"]) if hints else set()
            names=[fold(x) for x in hints["names"]] if hints else []
            clues=set(hints["words"]) if hints else set()
            results=[]
            counts={}
            done=ready.is_set()
            for rel,base,search,kind,suffix,modified,size in rows[:]:
                counts[kind]=counts.get(kind,0)+1
                if kinds and kind not in kinds: continue
                if ext and ext!=suffix: continue
                info=tags.get(rel,[])
                if label and label not in info: continue
                rank=0
                if words:
                    hay=search+(" "+fold(" ".join(info)) if info else "")
                    if not all(word in hay for word in words): continue
                    rank=0 if base==" ".join(words) else 1 if all(w in base for w in words) else 2
                if hints:
                    tokens=set(search.split())
                    exact=fold(rel.rsplit("/",1)[-1]) in names if names else False
                    if q["text"] in takes and q["text"] not in tokens: continue
                    hit=bool(takes.intersection(tokens))
                    overlap=len(tokens.intersection(clues))
                    if not exact and not hit and (takes or names or overlap<2): continue
                    rank=(0 if exact else 100)-min(overlap,30)
                results.append((rank,-modified,rel,size))
            if order=="Name": results.sort(key=lambda x:(x[0],x[2].rsplit("/",1)[-1].casefold(),x[2]))
            elif order=="Folder": results.sort(key=lambda x:(x[0],x[2].casefold()))
            elif order=="Largest": results.sort(key=lambda x:(x[0],-x[3],x[2]))
            else: results.sort()
            top=results[:q["limit"]]
            for i in range(0,len(top),16):
                emit(id=q['id'],items=[[rel,time.strftime("%d %b %H:%M",time.localtime(-stamp)),size] for _,stamp,rel,size in top[i:i+16]])
            emit(id=q["id"],total=len(results),counts=counts,done=done,errors=errors)
    def scan():
        nonlocal errors
        start=time.monotonic()
        stack=[root]
        while stack:
            directory=stack.pop()
            try:
                with os.scandir(directory) as entries:
                    for e in entries:
                        if e.name.startswith(".") or e.is_symlink(): continue
                        if e.is_dir(follow_symlinks=False):
                            if recursive and e.name not in ("node_modules","venv","__pycache__") and not e.name.endswith(".app"):
                                stack.append(e.path)
                            continue
                        suffix=e.name.rpartition(".")[2].lower()
                        kind=formats.get(suffix)
                        if not kind or not e.is_file(follow_symlinks=False): continue
                        try: st=e.stat(follow_symlinks=False)
                        except OSError:
                            errors+=1
                            continue
                        rel=e.path[len(root.rstrip("/"))+1:]
                        rows.append((rel,fold(e.name.rsplit(".",1)[0]),fold(rel),kind,suffix,st.st_mtime,st.st_size))
                        if time.monotonic()-start>0.6:
                            respond()
                            start=time.monotonic()
            except OSError: errors+=1
        ready.set()
        respond()
    emit(ready=True)
    threading.Thread(target=scan,daemon=True).start()
    for line in sys.stdin:
        q=json.loads(line)
        if "path" in q:
            emit(path=inspect_path(q["path"]),id=q["id"])
        else:
            request=q
            respond()

if __name__=="__main__": run()
`,
  audio: `import Foundation
import AVFoundation

func send(_ text:String) {
    FileHandle.standardOutput.write(Data((text + "\\n").utf8))
}
final class Playback: NSObject, AVAudioPlayerDelegate {
    var player: AVAudioPlayer?
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully ok: Bool) {
        send(ok ? "ended" : "error")
        exit(ok ? 0 : 1)
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        send("error")
        exit(1)
    }
    func command(_ input:String) {
        guard let p = player else { return }
        if input=="pause" { p.pause() }
        if input=="resume" && !p.play() { send("error"); exit(1) }
        if input.hasPrefix("seek "), let n=Double(input.dropFirst(5)) { p.currentTime=n }
        if input.hasPrefix("volume "), let n=Float(input.dropFirst(7)) { p.volume=n }
        send("time "+String(p.currentTime))
    }
}
let session=Playback()
do {
    let path=ProcessInfo.processInfo.environment["MAESTRO_FILE"]!
    let p=try AVAudioPlayer(contentsOf: URL(fileURLWithPath:path))
    session.player=p
    p.delegate=session
    p.volume=Float(ProcessInfo.processInfo.environment["MAESTRO_VOLUME"]!) ?? 0.75
    guard p.play() else {send("error");exit(1)}
    send("duration "+String(p.duration))
    DispatchQueue.global().async {
        while let line=readLine() {
            DispatchQueue.main.async {session.command(line)}
        }
        exit(0)
    }
    _=Timer.scheduledTimer(withTimeInterval:0.4,repeats:true) { _ in
        if p.isPlaying {send("time "+String(p.currentTime))}
    }
    RunLoop.main.run()
} catch {send("error");exit(1)}
`,
  thumbnail: `import base64,os,subprocess,sys,tempfile
with tempfile.TemporaryDirectory() as tmp:
    output=os.path.join(tmp,"preview.jpg")
    subprocess.run(["/usr/bin/sips","-Z","640","-s","format","jpeg","-s","formatOptions","65",sys.argv[1],"--out",output],check=True,stdout=subprocess.DEVNULL)
    with open(output,"rb") as image:
        print(base64.b64encode(image.read()).decode("ascii"))
`,
}
