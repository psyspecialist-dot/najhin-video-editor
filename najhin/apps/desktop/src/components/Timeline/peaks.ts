/**
 * Loader/cache for `.peaks` files produced by Rust (waveform.rs).
 * Format: "NJPK" + u32 LE peaksPerSecond + [i8 lo, i8 hi]*
 * Read through the Tauri asset protocol once; kept as Int8Array (≈1.4 MB / 2 h).
 */
import { native } from '../../bridge/native';

export interface Peaks { perSecond: number; count: number; data: Int8Array }

class PeaksCache {
  private cache = new Map<string, Peaks>();
  private pending = new Map<string, Promise<void>>();
  onLoaded?: () => void; // the Timeline re-paints when a waveform arrives

  get(path: string): Peaks | undefined {
    const hit = this.cache.get(path);
    if (hit) return hit;
    if (!this.pending.has(path)) {
      const p = native.readBinary(path).then(buf => {
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        if (String.fromCharCode(buf[0], buf[1], buf[2], buf[3]) !== 'NJPK') throw new Error('bad peaks file');
        const perSecond = dv.getUint32(4, true);
        const data = new Int8Array(buf.buffer, buf.byteOffset + 8, buf.byteLength - 8);
        this.cache.set(path, { perSecond, count: data.length / 2, data });
        this.onLoaded?.();
      }).catch(console.error).finally(() => this.pending.delete(path));
      this.pending.set(path, p);
    }
    return undefined;
  }
  evict(path: string) { this.cache.delete(path); }
}

export const peaksCache = new PeaksCache();

/** Image cache for thumbnail sprites; triggers a repaint through peaksCache.onLoaded when ready. */
class SpriteCache {
  private cache = new Map<string, HTMLImageElement>();
  onLoaded?: () => void;
  get(path: string): HTMLImageElement | undefined {
    const hit = this.cache.get(path);
    if (hit) return hit.complete && hit.naturalWidth > 0 ? hit : undefined;
    const img = new Image(); img.src = native.mediaUrl(path); img.onload = () => (this.onLoaded ?? peaksCache.onLoaded)?.();
    this.cache.set(path, img);
    return undefined;
  }
}
export const spriteCache = new SpriteCache();
