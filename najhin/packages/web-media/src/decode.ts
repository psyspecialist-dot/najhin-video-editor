/**
 * Frame-accurate, clock-free video source for export: mp4box (demux) → WebCodecs VideoDecoder.
 *
 * Why: an HTMLVideoElement is paced by the browser media pipeline (even at playbackRate 8× it stalls on
 * weak/GPU-less machines, and it drops frames). Decoding compressed samples ourselves is deterministic:
 * every output frame gets exactly the source frame whose presentation time covers it, and the loop runs as
 * fast as the decoder (hardware when available) can go.
 *
 * Supports ISO-BMFF (mp4/m4v/mov) with H.264 / HEVC / VP9 / AV1 tracks. Anything else falls back to the
 * element-based scanner in export.ts (VideoSource).
 */
import { createFile, DataStream, type ISOFile, type MP4Info, type MP4Sample, type MP4Track } from 'mp4box';

/** Common contract shared with the element-based VideoSource. */
export interface FrameSource {
  /** Drawable for the compositor (canvas kept in sync with the decoded frame). */
  el: HTMLCanvasElement | HTMLVideoElement;
  /** Make the frame for `local` (seconds in source time) available on `el`. */
  ensure(local: number, speed: number, frameDur: number): Promise<void>;
  pause(): void;
  dispose(): void;
  readonly label: string;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function codecDescription(trak: any): Uint8Array | undefined {
  const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
  const box = entry?.avcC ?? entry?.hvcC ?? entry?.vpcC ?? entry?.av1C;
  if (!box) return undefined;
  const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
  box.write(stream);
  return new Uint8Array(stream.buffer, 8); // strip the 8-byte box header
}

/** Rotation (deg) from the track header matrix (phone footage). */
function trackRotation(trak: any): number {
  const m: number[] | undefined = trak?.tkhd?.matrix; if (!m || m.length < 9) return 0;
  const a = m[0] / 65536, b = m[1] / 65536;
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return ((deg % 360) + 360) % 360;
}

export class DecodedSource implements FrameSource {
  el: HTMLCanvasElement;
  label = 'VideoDecoder';
  private ctx: CanvasRenderingContext2D;
  private decoder!: VideoDecoder;
  private cfg!: VideoDecoderConfig;
  private samples: MP4Sample[] = [];
  private feedIdx = 0;
  private pending: VideoFrame[] = [];
  private cur: VideoFrame | null = null;
  private dirty = false;
  private flushed = false;
  private err: Error | null = null;
  private wake: (() => void) | null = null;
  private rotation = 0;
  private durationUs = 0;
  /** Presentation time of the first frame — source time 0 maps to it (composition offsets / edit lists). */
  private baseUs = 0;

  private onLog?: (l: string) => void;
  private constructor(private track: MP4Track, rotation: number) {
    this.rotation = rotation;
    const rot = rotation === 90 || rotation === 270;
    const w = track.video?.width ?? track.track_width, h = track.video?.height ?? track.track_height;
    this.el = document.createElement('canvas'); this.el.width = rot ? h : w; this.el.height = rot ? w : h;
    this.ctx = this.el.getContext('2d', { alpha: false, desynchronized: true })!;
    this.durationUs = Math.round((track.duration / track.timescale) * 1e6);
  }

  /** Open a URL; resolves to null when this source cannot be decoded with WebCodecs (caller falls back). */
  static async open(url: string, onLog?: (l: string) => void): Promise<DecodedSource | null> {
    if (typeof VideoDecoder === 'undefined') return null;
    let file: ISOFile; let info: MP4Info | null = null; let src: DecodedSource | null = null;
    try {
      file = createFile();
      const ready = new Promise<MP4Info>((res, rej) => { file.onReady = res; file.onError = e => rej(new Error(String(e))); });
      const res = await fetch(url); if (!res.ok || !res.body) throw new Error(`fetch ${res.status}`);
      const reader = res.body.getReader(); let offset = 0; let done = false;
      const samplesDone = new Promise<void>(r => { (file as any).__done = r; });
      // Parse `moov` first (header may be at the end for non-faststart files — mp4box buffers until it finds it).
      const pump = async () => {
        while (!done) {
          const { value, done: d } = await reader.read();
          if (d) { done = true; file.flush(); (file as any).__done(); break; }
          const buf = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as any; buf.fileStart = offset; offset += value.byteLength;
          file.appendBuffer(buf);
        }
      };
      const pumping = pump();
      info = await Promise.race([ready, pumping.then(() => info ?? Promise.reject(new Error('no moov')))]) as MP4Info;
      const track = info.videoTracks[0]; if (!track) throw new Error('no video track');
      const trak = file.getTrackById(track.id);
      src = new DecodedSource(track, trackRotation(trak)); src.onLog = onLog;
      const description = codecDescription(trak);
      const base: VideoDecoderConfig = { codec: track.codec, codedWidth: track.video?.width, codedHeight: track.video?.height, description, optimizeForLatency: true } as VideoDecoderConfig;
      let cfg: VideoDecoderConfig | null = null;
      for (const hw of ['prefer-hardware', 'no-preference'] as const) {
        const r = await VideoDecoder.isConfigSupported({ ...base, hardwareAcceleration: hw }).catch(() => null);
        if (r?.supported) { cfg = { ...base, hardwareAcceleration: hw }; break; }
      }
      if (!cfg) throw new Error(`codec ${track.codec} not decodable here`);
      src.cfg = cfg; src.label = `VideoDecoder ${track.codec} (${cfg.hardwareAcceleration === 'prefer-hardware' ? 'hardware' : 'software'})`;
      // Collect every sample (compressed — roughly the file size in memory). Samples arrive in decode order.
      file.onSamples = (_id, _user, s) => { for (const x of s) src!.samples.push(x); };
      file.setExtractionOptions(track.id, null, { nbSamples: 256 });
      file.start();
      await pumping; await samplesDone;
      if (!src.samples.length) throw new Error('no samples');
      src.baseUs = Math.min(...src.samples.slice(0, 64).map(x => Math.round((x.cts / x.timescale) * 1e6)));
      src.makeDecoder();
      onLog?.(`source: ${url.split('/').pop()?.split('#')[0]} → ${src.label}, ${src.samples.length} samples${src.rotation ? `, rotation ${src.rotation}°` : ''}`);
      return src;
    } catch (e: any) {
      onLog?.(`source: ${url.split('/').pop()?.split('#')[0]} — WebCodecs decode unavailable (${e?.message ?? e}), using media element`);
      src?.dispose();
      return null;
    }
  }

  private makeDecoder() {
    this.decoder = new VideoDecoder({
      output: f => { this.pending.push(f); if (this.pending.length > 1 && f.timestamp < this.pending[this.pending.length - 2].timestamp) this.pending.sort((a, b) => a.timestamp - b.timestamp); this.wake?.(); },
      error: e => { this.err = e as Error; this.wake?.(); },
    });
    this.decoder.configure(this.cfg);
    this.flushed = false;
  }

  private tsUs(s: MP4Sample) { return Math.round((s.cts / s.timescale) * 1e6) - this.baseUs; }
  private durUs(s: MP4Sample) { return Math.max(1, Math.round((s.duration / s.timescale) * 1e6)); }

  /** Index (decode order) of the last sync sample whose presentation time ≤ t. */
  private syncBefore(tUs: number): number {
    let best = 0;
    for (let i = 0; i < this.samples.length; i++) { const s = this.samples[i]; if (s.is_sync && this.tsUs(s) <= tUs) best = i; else if (this.tsUs(s) > tUs + 2e6) break; }
    return best;
  }

  private async restartAt(tUs: number) {
    for (const f of this.pending) f.close(); this.pending = [];
    this.cur?.close(); this.cur = null;
    if (this.decoder.state !== 'closed') { try { this.decoder.reset(); this.decoder.configure(this.cfg); } catch { this.makeDecoder(); } }
    else this.makeDecoder();
    this.flushed = false; this.err = null;
    this.feedIdx = this.syncBefore(tUs);
  }

  private feed(limit = 12) {
    while (this.feedIdx < this.samples.length && this.decoder.decodeQueueSize < limit && this.pending.length < 8) {
      const s = this.samples[this.feedIdx++];
      this.decoder.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta', timestamp: this.tsUs(s), duration: this.durUs(s), data: s.data }));
    }
  }

  private promote(tUs: number) {
    while (this.pending.length && this.pending[0].timestamp <= tUs) { this.cur?.close(); this.cur = this.pending.shift()!; this.dirty = true; }
    // nothing at/before t yet (t precedes the first decoded frame): the earliest frame is the right picture
    if (!this.cur && this.pending.length) { this.cur = this.pending.shift()!; this.dirty = true; }
  }

  async ensure(local: number, _speed: number, _frameDur: number): Promise<void> {
    const tUs = Math.max(0, Math.min(Math.round(local * 1e6), Math.max(0, this.durationUs - 1)));
    if (!this.cur) await this.restartAt(tUs);
    else if (tUs < this.cur.timestamp) await this.restartAt(tUs); // backwards (reverse / repeated clip)
    else if (tUs > this.cur.timestamp + 1.5e6 && this.syncBefore(tUs) > this.syncBefore(this.cur.timestamp)) await this.restartAt(tUs); // forward jump across a keyframe: seek instead of decoding everything
    const deadline = performance.now() + 8000; let warned = false;
    for (;;) {
      if (!warned && performance.now() > deadline - 6000) { warned = true; this.onLog?.(`decoder slow at t=${tUs}µs: state=${this.decoder.state} queue=${this.decoder.decodeQueueSize} pending=${this.pending.length} fed=${this.feedIdx}/${this.samples.length} cur=${this.cur?.timestamp ?? 'none'} flushed=${this.flushed}`); }
      if (this.err) throw this.err;
      this.promote(tUs);
      const next = this.pending[0];
      if (this.cur && next && next.timestamp > tUs) break;                  // cur covers t
      if (this.cur && this.cur.timestamp + (this.cur.duration ?? 0) > tUs && this.feedIdx >= this.samples.length && this.flushed) break;
      if (this.feedIdx >= this.samples.length) {
        if (!this.flushed) { this.flushed = true; await this.decoder.flush().catch(() => {}); continue; }
        if (!this.pending.length) break;                                    // end of stream: keep last frame
      }
      this.feed();
      if (this.pending.length && this.pending[0].timestamp <= tUs) continue;
      if (this.pending.length && this.cur) break;
      if (performance.now() > deadline) throw new Error(`decoder timeout (state=${this.decoder.state} queue=${this.decoder.decodeQueueSize} pending=${this.pending.length} fed=${this.feedIdx}/${this.samples.length} cur=${this.cur ? this.cur.timestamp : 'none'} t=${tUs}µs err=${(this.err as Error | null)?.message ?? "none"})`);
      await Promise.race([new Promise<void>(r => { this.wake = r; }), sleep(250)]); this.wake = null;
    }
    if (this.dirty && this.cur) this.blit();
  }

  private blit() {
    const f = this.cur!; const { ctx, el } = this; this.dirty = false;
    if (!this.rotation) { ctx.drawImage(f, 0, 0, el.width, el.height); return; }
    ctx.save(); ctx.translate(el.width / 2, el.height / 2); ctx.rotate((this.rotation * Math.PI) / 180);
    const w = this.rotation % 180 ? el.height : el.width, h = this.rotation % 180 ? el.width : el.height;
    ctx.drawImage(f, -w / 2, -h / 2, w, h); ctx.restore();
  }

  pause() { /* nothing is playing */ }
  dispose() {
    for (const f of this.pending) f.close(); this.pending = []; this.cur?.close(); this.cur = null;
    try { this.decoder?.close(); } catch { /* already closed */ }
    this.samples = [];
  }
}
