/* Minimal typings for mp4box.js 0.5.x (ISO BMFF demuxer) — only what the decoder path uses. */
declare module 'mp4box' {
  export interface MP4Track {
    id: number; codec: string; timescale: number; duration: number; nb_samples: number;
    movie_duration: number; movie_timescale: number;
    video?: { width: number; height: number }; audio?: { sample_rate: number; channel_count: number };
    track_width: number; track_height: number;
  }
  export interface MP4Info { duration: number; timescale: number; isFragmented: boolean; videoTracks: MP4Track[]; audioTracks: MP4Track[]; tracks: MP4Track[] }
  export interface MP4Sample { number: number; track_id: number; timescale: number; dts: number; cts: number; duration: number; is_sync: boolean; size: number; data: Uint8Array; description: any }
  export interface MP4ArrayBuffer extends ArrayBuffer { fileStart: number }
  export class DataStream {
    static BIG_ENDIAN: boolean;
    constructor(arrayBuffer?: ArrayBuffer, byteOffset?: number, endianness?: boolean);
    buffer: ArrayBuffer;
  }
  export interface ISOFile {
    onReady?: (info: MP4Info) => void;
    onError?: (e: string) => void;
    onSamples?: (id: number, user: unknown, samples: MP4Sample[]) => void;
    appendBuffer(data: MP4ArrayBuffer): number;
    start(): void; stop(): void; flush(): void;
    setExtractionOptions(id: number, user?: unknown, opts?: { nbSamples?: number; rapAlignement?: boolean }): void;
    getTrackById(id: number): any;
    releaseUsedSamples(id: number, sampleNumber: number): void;
  }
  export function createFile(): ISOFile;
}
