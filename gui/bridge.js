// Fixed local helpers. Paths are data, never executable source.
module.exports = {
  indexer: require("./indexer.js"),
  audio: `import Foundation
import AVFoundation
import Accelerate

let env = ProcessInfo.processInfo.environment
func send(_ text:String) {
    FileHandle.standardOutput.write(Data((text + "\\n").utf8))
}

// Each bar is the peak magnitude across every channel in its time window.
// Read in bounded chunks at background priority, independent of playback.
func waveform(_ url: URL, _ version:String) throws {
    let file = try AVAudioFile(forReading: url)
    let length = file.length
    let format = file.processingFormat
    guard length > 0, length < Int64(format.sampleRate * 3600),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16384),
          let samples = buffer.floatChannelData else { return }
    var peaks = [Int]()
    var offset:Int64 = 0
    for i in 1...80 {
        let end = length * Int64(i) / 80
        var peak: Float = 0
        while offset < end {
            try file.read(into: buffer, frameCount: UInt32(min(16384, end - offset)))
            let n = buffer.frameLength
            guard n > 0 else { return }
            for channel in 0..<Int(format.channelCount) {
                var value: Float = 0
                vDSP_maxmgv(samples[channel], 1, &value, vDSP_Length(n))
                if value.isFinite { peak = max(value,peak) }
            }
            offset += Int64(n)
        }
        peaks.append(Int(min(1,peak)*1000))
    }
    send("wave " + version + " " + peaks.map(String.init).joined(separator:" "))
}

final class Playback: NSObject, AVAudioPlayerDelegate {
    var player: AVAudioPlayer?
    var a = 0.0, b = 0.0
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully ok: Bool) {
        if ok && b > a { player.currentTime = a; if player.play() {return} }
        send(ok ? "ended" : "error")
        exit(ok ? 0 : 1)
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        send("error")
        exit(1)
    }
    func command(_ input:String) {
        guard let p = player else { return }
        let parts = input.split(separator: " ")
        if input=="pause" { p.pause() }
        if input=="resume" && !p.play() { send("error"); exit(1) }
        if parts.count == 2, let n=Double(parts[1]), n.isFinite {
            switch parts[0] {
            case "seek": p.currentTime = max(0,min(p.duration-0.02,n))
            case "volume": p.volume = Float(max(0,min(1,n)))
            case "rate": p.rate = Float(max(0.5,min(2,n)))
            default: break
            }
        }
        if parts.count == 3 && parts[0]=="loop" {
            a=Double(parts[1]) ?? 0
            b=Double(parts[2]) ?? 0
        }
        send("time "+String(p.currentTime))
    }
}
// A bounded local decoder for unsupported Ogg/ASF codecs. The forced demuxer
// and pipe-only output exclude playlists, remote URLs and output files.
func decodedPlayer(_ url: URL) throws -> AVAudioPlayer {
    let dec = Process()
    let pipe = Pipe()
    guard let binary = ["/opt/homebrew/bin/ffmpeg","/usr/local/bin/ffmpeg"].first(where: {
        FileManager.default.isExecutableFile(atPath:$0)
    }) else { throw CocoaError(.fileReadUnsupportedScheme) }
    dec.executableURL=URL(fileURLWithPath:binary)
    let format=url.pathExtension.lowercased()=="wma" ? "asf" : "ogg"
    dec.arguments=["-nostdin","-v","error","-protocol_whitelist","file,pipe","-f",format,"-i",url.path,
                   "-map","0:a:0","-ac","2","-ar","44100","-c:a","pcm_s16le","-f","wav","pipe:1"]
    dec.standardInput=FileHandle.nullDevice
    dec.standardOutput=pipe
    dec.standardError=FileHandle.nullDevice
    try dec.run()
    defer {
        if dec.isRunning {dec.terminate()}
        dec.waitUntilExit()
    }
    var data=Data()
    while true {
        let block=pipe.fileHandleForReading.readData(ofLength:65536)
        if block.isEmpty {break}
        data.append(block)
        if data.count>96*1024*1024 {
            pipe.fileHandleForReading.closeFile()
            throw CocoaError(.fileReadTooLarge)
        }
    }
    dec.waitUntilExit()
    guard dec.terminationStatus==0 else {throw CocoaError(.fileReadCorruptFile)}
    return try AVAudioPlayer(data:data)
}

let session=Playback()
do {
    let url = URL(fileURLWithPath: env["MAESTRO_FILE"]!)
    guard try url.resourceValues(forKeys:[.isRegularFileKey, .isSymbolicLinkKey]).isRegularFile == true else {exit(1)}
    func begin(_ p: AVAudioPlayer) -> Bool {
        session.player=p
        p.delegate=session
        p.volume=Float(env["MAESTRO_VOLUME"]!) ?? 0.75
        p.enableRate=true
        p.rate=Float(env["MAESTRO_RATE"] ?? "") ?? 1
        if let offset=Double(env["MAESTRO_OFFSET"] ?? ""), offset < p.duration {p.currentTime=offset}
        return p.play()
    }
    let ext=url.pathExtension.lowercased()
    let first=try? AVAudioPlayer(contentsOf:url)
    if first.map(begin) != true {
        guard ["ogg","opus","oga","wma"].contains(ext),
              try begin(decodedPlayer(url)) else {send("error");exit(1)}
    }
    let p=session.player!
    let props=try url.resourceValues(forKeys:[.contentModificationDateKey,.fileSizeKey])
    let version=String(props.contentModificationDate?.timeIntervalSince1970 ?? 0)+"-"+String(props.fileSize ?? 0)
    send("duration "+String(p.duration)+" "+String(p.currentTime)+" "+version)
    if env["MAESTRO_WAVE"] != version {
        DispatchQueue.global(qos:.utility).async {try? waveform(url,version)}
    }
    DispatchQueue.global().async {
        while let line=readLine() {
            DispatchQueue.main.async {session.command(line)}
        }
        exit(0)
    }
    var ticks = 0
    _=Timer.scheduledTimer(withTimeInterval:0.05,repeats:true) { _ in
        guard p.isPlaying else {return}
        if session.b > session.a && p.currentTime >= session.b { p.currentTime=session.a }
        ticks += 1
        if ticks % 6 == 0 {send("time "+String(p.currentTime))}
    }
    RunLoop.main.run()
} catch {send("error");exit(1)}
`,
  thumbnail: `import os,sys,subprocess,json,stat,time,base64,tempfile,re
path,mode=sys.argv[1:3]
st=os.lstat(path)
if not stat.S_ISREG(st.st_mode): sys.exit(1)
def run(args):
    return subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=8,check=True).stdout

# Only allow local, self-contained audio/video containers. No network, concat or playlist inputs.
tools=next((d for d in ('/opt/homebrew/bin','/usr/local/bin','/usr/bin') if os.path.isfile(d+'/ffprobe')),None)
options=['-v','error','-protocol_whitelist','file,pipe','-format_whitelist','mp3,wav,flac,aac,mov,ogg,aiff,caf,asf,matroska,avi,mpeg','-i',path]
def jpeg(width):
    data=run([tools+'/ffmpeg','-nostdin','-threads','1']+options+['-map','0:v:0','-frames:v','1','-vf','scale='+str(width)+':'+str(width)+':force_original_aspect_ratio=decrease','-f','image2pipe','-vcodec','mjpeg','pipe:1'])
    return base64.b64encode(data).decode() if len(data)<400000 else ''
if mode in ('large','thumb','poster'):
    if mode=='poster':
        print(jpeg(320))
    else:
        with tempfile.TemporaryDirectory() as d:
            out=os.path.join(d,'preview.jpg')
            run(['/usr/bin/sips','-Z','1600' if mode=='large' else '320','-s','format','jpeg','-s','formatOptions','76',path,'--out',out])
            with open(out,'rb') as f: print(base64.b64encode(f.read(1800000)).decode())
    sys.exit()

stamp=lambda n: time.strftime('%d %b %Y %H:%M:%S',time.localtime(n))
fields={'Bytes':str(st.st_size),'Modified':stamp(st.st_mtime)}
if hasattr(st,'st_birthtime'): fields['Created']=stamp(st.st_birthtime)
art=''
try:
    if mode=='Images':
        data=run(['/usr/bin/sips','-g','pixelWidth','-g','pixelHeight','-g','format','-g','space',path]).decode()
        for key,value in re.findall(r'^  (\\w+): (.+)$',data,re.M):
            fields[{'pixelWidth':'Width','pixelHeight':'Height','format':'Format','space':'Colour space'}.get(key,key)]=value
    elif tools and mode!='MIDI':
        data=json.loads(run([tools+'/ffprobe','-show_format','-show_streams','-of','json']+options))
        fmt=data.get('format',{})
        if fmt.get('duration'): fields['Seconds']=str(round(float(fmt['duration']),3))
        if fmt.get('bit_rate'): fields['Bitrate']=str(round(float(fmt['bit_rate'])/1000))+' kb/s'
        tags=dict(fmt.get('tags',{}))
        for stream in data.get('streams',[]):
            typ=stream.get('codec_type')
            if stream.get('disposition',{}).get('attached_pic'):
                if mode=='Audio': art=jpeg(480)
                continue
            if typ not in ('audio','video'): continue
            fields[typ.capitalize()]=stream.get('codec_name','')
            tags.update(stream.get('tags',{}))
            if typ=='audio':
                fields['Sample rate']=str(stream['sample_rate'])+' Hz'
                fields['Channels']=str(stream['channels'])
            elif typ=='video':
                fields['Resolution']=str(stream['width'])+' × '+str(stream['height'])
                n,d=map(int,stream['avg_frame_rate'].split('/'))
                if d: fields['Frame rate']=str(round(n/d,3))+' fps'
        names={'title':'Title','artist':'Artist','album':'Album','album_artist':'Album artist','track':'Track','genre':'Genre','date':'Date','year':'Year','bpm':'BPM','tbpm':'BPM','initial_key':'Key','initialkey':'Key','key':'Key','tkey':'Key'}
        for k,v in tags.items():
            if k.lower() in names: fields[names[k.lower()]]=' '.join(v.split())[:160]
    elif mode=='Audio':
        data=run(['/usr/bin/afinfo',path]).decode()
        for key,value in re.findall(r'^(Data format|estimated duration|bit rate):\\s*([^\\n]+)',data,re.M):
            fields[key.capitalize()]=value
except (ValueError,KeyError,OSError,subprocess.SubprocessError):
    pass
print(json.dumps({'fields':fields,'art':art,'version':str(st.st_mtime_ns)+'-'+str(st.st_size)}))
`,
}
