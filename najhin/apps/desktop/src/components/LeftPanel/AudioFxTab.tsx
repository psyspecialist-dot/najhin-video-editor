/** Audio Effects: gain, noise removal, normalize, compressor, pitch, fades — applied to selected clip(s). */
import { TICKS_PER_SECOND, type AudioFx } from '@najhin/shared-types';
import { useStore, useSelection, useDoc } from '../../hooks/useTimeline';

const DEFAULT_FX: AudioFx = { gainDb: 0, noiseRemoval: false, noiseRemovalStrength: 0.5, normalize: false, compressor: false, pitchSemitones: 0 };

export function AudioFxTab() {
  const store = useStore(); const sel = useSelection(); const clips = useDoc(p => p.clips);
  const first = [...sel][0]; const clip = first ? clips[first] : undefined;
  const fx = { ...DEFAULT_FX, ...clip?.audioFx };
  const set = (patch: Partial<AudioFx>) => { store.beginBatch('Audio FX'); for (const id of sel) store.updateClip(id, { audioFx: { ...DEFAULT_FX, ...clips[id].audioFx, ...patch } }, 'Audio FX'); store.endBatch(); };
  const dis = !sel.size;
  return (
    <div className="tab-pane">
      <header className="pane-title">Audio Effects</header>
      <div className="pane-scroll">
        {dis && <p className="hint">Select a clip with audio to apply effects.</p>}
        <section className="preset-group"><h4>Quick apply</h4><div className="preset-grid">
          <button className="preset-card" disabled={dis} onClick={() => set({ noiseRemoval: true })}><span className="preset-glyph">🔇</span><span className="preset-label">Noise removal</span></button>
          <button className="preset-card" disabled={dis} onClick={() => set({ normalize: true })}><span className="preset-glyph">📶</span><span className="preset-label">Normalize</span></button>
          <button className="preset-card" disabled={dis} onClick={() => set({ compressor: true })}><span className="preset-glyph">🎛</span><span className="preset-label">Compressor</span></button>
          <button className="preset-card" disabled={dis} onClick={() => { for (const id of sel) store.updateClip(id, { fadeInTicks: TICKS_PER_SECOND, fadeOutTicks: TICKS_PER_SECOND }, 'Fade'); }}><span className="preset-glyph">◢◣</span><span className="preset-label">Fade in/out 1 s</span></button>
        </div></section>
        <section className="preset-group"><h4>Parameters</h4>
          <label className="field"><span>Gain (dB) {fx.gainDb > 0 ? '+' : ''}{fx.gainDb}</span><input type="range" min={-30} max={20} step={1} value={fx.gainDb} disabled={dis} onChange={e => set({ gainDb: +e.target.value })} /></label>
          <label className="field check"><input type="checkbox" checked={fx.noiseRemoval} disabled={dis} onChange={e => set({ noiseRemoval: e.target.checked })} /><span>Noise removal (afftdn)</span></label>
          <label className="field"><span>Strength {Math.round(fx.noiseRemovalStrength * 100)}%</span><input type="range" min={0} max={1} step={0.05} value={fx.noiseRemovalStrength} disabled={dis || !fx.noiseRemoval} onChange={e => set({ noiseRemovalStrength: +e.target.value })} /></label>
          <label className="field check"><input type="checkbox" checked={fx.normalize} disabled={dis} onChange={e => set({ normalize: e.target.checked })} /><span>Loudness normalize (−16 LUFS)</span></label>
          <label className="field check"><input type="checkbox" checked={fx.compressor} disabled={dis} onChange={e => set({ compressor: e.target.checked })} /><span>Compressor</span></label>
          <label className="field"><span>Pitch (semitones) {fx.pitchSemitones}</span><input type="range" min={-12} max={12} step={1} value={fx.pitchSemitones} disabled={dis} onChange={e => set({ pitchSemitones: +e.target.value })} /></label>
          <button className="btn small" disabled={dis} onClick={() => { for (const id of sel) store.updateClip(id, { audioFx: undefined }, 'Reset audio FX'); }}>Reset</button>
        </section>
        <p className="hint">Gain and fades are audible in the preview; noise removal, normalize, compressor and pitch are rendered by FFmpeg on export (<code>afftdn</code>, <code>loudnorm</code>, <code>acompressor</code>, <code>rubberband</code>).</p>
      </div>
    </div>
  );
}
