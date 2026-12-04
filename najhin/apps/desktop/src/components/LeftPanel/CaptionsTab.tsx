/**
 * Captions & Markers tab.
 *  Captions: list (click → seek, edit inline), add at playhead, split, delete, import .srt/.vtt, export .srt, style, auto-chunk a transcript.
 *  Markers:  list (click → seek, rename, colour), add at playhead, remove, clear, export as chapters (YouTube format).
 * Captions render live on the canvas (compositor.drawCaption) and burn in on export when "Burn captions" is checked.
 */
import { useRef, useState } from 'react';
import { TICKS_PER_SECOND, type Caption } from '@najhin/shared-types';
import { formatTimecode, parseCaptions, toSrt, toVtt, autoChunk, DEFAULT_CAPTION_STYLE } from '@najhin/timeline-engine';
import { useStore, useDoc, usePlayhead, useSettings } from '../../hooks/useTimeline';
import { native } from '../../bridge/native';
import { flash } from './MediaBin';

const MARKER_COLORS = ['#22c55e', '#3b82f6', '#f59e0b', '#ef4444', '#a855f7', '#ec4899'];

export function CaptionsTab() {
  const store = useStore(); const ph = usePlayhead(); const settings = useSettings();
  const captions = useDoc(p => p.captions ?? []); const style = useDoc(p => ({ ...DEFAULT_CAPTION_STYLE, ...p.captionStyle })); const markers = useDoc(p => p.markers);
  const [sub, setSub] = useState<'captions' | 'markers' | 'style'>('captions');
  const [transcript, setTranscript] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const tc = (t: number) => formatTimecode(t, settings.fps);
  const current = captions.find(c => ph >= c.startTicks && ph < c.endTicks);

  const importFile = async (f: File) => { const list = parseCaptions(await f.text()); if (!list.length) return flash('No cues found in that file'); store.setCaptions(list, `Import ${f.name}`); flash(`${list.length} captions imported`); };
  const exportSrt = (vtt = false) => native.saveTextFile(`${settings.name}.${vtt ? 'vtt' : 'srt'}`, vtt ? toVtt(captions) : toSrt(captions), vtt ? 'text/vtt' : 'application/x-subrip').then(p => p && flash('Captions exported'));
  const chunk = () => { if (!transcript.trim()) return; const dur = Math.max(TICKS_PER_SECOND, store.durationTicks() - ph); store.setCaptions([...captions.filter(c => c.endTicks <= ph || c.startTicks >= ph + dur), ...autoChunk(transcript, ph, dur)], 'Auto captions'); setTranscript(''); flash('Transcript split into captions from the playhead'); };
  const exportChapters = () => { const txt = [...markers].sort((a, b) => a.atTicks - b.atTicks).map(m => { const s = Math.floor(m.atTicks / TICKS_PER_SECOND); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')} ${m.label}`; }).join('\n'); native.saveTextFile(`${settings.name}-chapters.txt`, (markers[0]?.atTicks ? '00:00 Intro\n' : '') + txt).then(p => p && flash('Chapters exported')); };

  return (
    <div className="tab-pane">
      <header className="pane-title">Captions & Markers</header>
      <div className="seg wide sub-tabs">
        <button className={sub === 'captions' ? 'on' : ''} onClick={() => setSub('captions')}>💬 Captions ({captions.length})</button>
        <button className={sub === 'markers' ? 'on' : ''} onClick={() => setSub('markers')}>🔖 Markers ({markers.length})</button>
        <button className={sub === 'style' ? 'on' : ''} onClick={() => setSub('style')}>Aa Style</button>
      </div>
      {sub === 'captions' && (<>
        <div className="pane-toolbar wrap">
          <button className="btn primary small" onClick={() => { const id = store.addCaption(ph, ph + 3 * TICKS_PER_SECOND, 'New caption'); setTimeout(() => document.getElementById(`cap-${id}`)?.querySelector('textarea')?.focus(), 50); }}>＋ Add at playhead</button>
          <button className="btn small" disabled={!current} onClick={() => current && store.splitCaption(current.id, ph)}>Split</button>
          <button className="btn small" onClick={() => fileRef.current?.click()}>Import .srt/.vtt</button>
          <input ref={fileRef} type="file" accept=".srt,.vtt,text/plain" hidden onChange={e => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = ''; }} />
          <button className="btn small" disabled={!captions.length} onClick={() => exportSrt(false)}>Export .srt</button>
          <button className="btn small" disabled={!captions.length} onClick={() => exportSrt(true)}>.vtt</button>
        </div>
        <div className="pane-scroll">
          {!captions.length && <p className="hint">No captions yet. Add one at the playhead, import an .srt/.vtt file, or paste a transcript below and let Najhin time it.</p>}
          <ul className="cap-list">
            {captions.map(c => <CaptionRow key={c.id} c={c} active={current?.id === c.id} tc={tc} onSeek={() => store.seek(c.startTicks)} onChange={p => store.updateCaption(c.id, p)} onRemove={() => store.removeCaption(c.id)} onSetIn={() => store.updateCaption(c.id, { startTicks: Math.min(ph, c.endTicks - 1) })} onSetOut={() => store.updateCaption(c.id, { endTicks: Math.max(ph, c.startTicks + 1) })} />)}
          </ul>
          <section className="preset-group"><h4>Transcript → captions</h4>
            <textarea rows={4} value={transcript} onChange={e => setTranscript(e.target.value)} placeholder="Paste a transcript; it will be split into ~42-character cues spread from the playhead to the end of the timeline." />
            <div className="bin-actions"><button className="btn small" disabled={!transcript.trim()} onClick={chunk}>Create captions</button>{captions.length > 0 && <button className="btn small danger" onClick={() => { if (confirm('Remove all captions?')) store.setCaptions([], 'Clear captions'); }}>Clear all</button>}</div>
          </section>
          <p className="hint">Automatic speech-to-text runs in the desktop build (Whisper via FFmpeg sidecar); in the browser, import a transcript or .srt.</p>
        </div>
      </>)}
      {sub === 'markers' && (<>
        <div className="pane-toolbar wrap">
          <button className="btn primary small" onClick={() => store.addMarker(ph)}>＋ Marker at playhead</button>
          <button className="btn small" disabled={!markers.length} onClick={exportChapters} title="YouTube chapters text">Export chapters</button>
          <button className="btn small danger" disabled={!markers.length} onClick={() => { if (confirm(`Remove ${markers.length} markers?`)) store.clearMarkers(); }}>Clear</button>
        </div>
        <div className="pane-scroll">
          {!markers.length && <p className="hint">Markers mark chapters, to-dos and sync points. Press <b>M</b> on the timeline, double-click the ruler, or drag a flag to move it. Ctrl+[ / ] jump between markers.</p>}
          <ul className="marker-list">
            {markers.map(m => (
              <li key={m.id} className={Math.abs(m.atTicks - ph) < 1 ? 'on' : ''}>
                <button className="mk-color" style={{ background: m.color }} title="Colour" onClick={() => store.updateMarker(m.id, { color: MARKER_COLORS[(MARKER_COLORS.indexOf(m.color) + 1) % MARKER_COLORS.length] })} />
                <button className="link mono" onClick={() => store.seek(m.atTicks)}>{tc(m.atTicks)}</button>
                <input value={m.label} onChange={e => store.updateMarker(m.id, { label: e.target.value })} onKeyDown={e => e.stopPropagation()} />
                <button className="btn-icon" title="Move to playhead" onClick={() => store.updateMarker(m.id, { atTicks: ph })}>⤓</button>
                <button className="btn-icon" title="Remove" onClick={() => store.removeMarker(m.id)}>✕</button>
              </li>
            ))}
          </ul>
        </div>
      </>)}
      {sub === 'style' && (
        <div className="pane-scroll insp-body">
          <section className="insp-section"><h4>Caption style</h4>
            <label className="field"><span>Font</span><select value={style.fontFamily} onChange={e => store.setCaptionStyle({ fontFamily: e.target.value })}>{['Inter', 'Arial', 'Georgia', 'Verdana', 'Trebuchet MS', 'Courier New', 'Impact'].map(f => <option key={f}>{f}</option>)}</select></label>
            <label className="field slider"><span>Size<b>{style.fontSize}</b></span><input type="range" min={20} max={96} value={style.fontSize} onChange={e => store.setCaptionStyle({ fontSize: +e.target.value })} /></label>
            <label className="field"><span>Text</span><input type="color" value={style.color} onChange={e => store.setCaptionStyle({ color: e.target.value })} /></label>
            <label className="field"><span>Background</span><span className="field-input"><input type="color" value={style.background.slice(0, 7)} onChange={e => store.setCaptionStyle({ background: e.target.value + 'b3' })} /><button className="btn small" onClick={() => store.setCaptionStyle({ background: 'transparent' })}>None</button></span></label>
            <label className="field check"><input type="checkbox" checked={style.outline} onChange={e => store.setCaptionStyle({ outline: e.target.checked })} /><span>Outline</span></label>
            <label className="field check"><input type="checkbox" checked={style.uppercase} onChange={e => store.setCaptionStyle({ uppercase: e.target.checked })} /><span>UPPERCASE</span></label>
            <label className="field"><span>Position</span><div className="seg"><button className={style.position === 'bottom' ? 'on' : ''} onClick={() => store.setCaptionStyle({ position: 'bottom' })}>Bottom</button><button className={style.position === 'top' ? 'on' : ''} onClick={() => store.setCaptionStyle({ position: 'top' })}>Top</button></div></label>
            <label className="field"><span>Align</span><div className="seg">{(['left', 'center', 'right'] as const).map(a => <button key={a} className={style.align === a ? 'on' : ''} onClick={() => store.setCaptionStyle({ align: a })}>{a}</button>)}</div></label>
            <label className="field slider"><span>Max width<b>{Math.round(style.maxWidth * 100)}%</b></span><input type="range" min={0.3} max={1} step={0.05} value={style.maxWidth} onChange={e => store.setCaptionStyle({ maxWidth: +e.target.value })} /></label>
            <button className="btn small" onClick={() => store.setCaptionStyle(DEFAULT_CAPTION_STYLE)}>Reset style</button>
          </section>
        </div>
      )}
    </div>
  );
}

function CaptionRow({ c, active, tc, onSeek, onChange, onRemove, onSetIn, onSetOut }: { c: Caption; active: boolean; tc: (t: number) => string; onSeek: () => void; onChange: (p: Partial<Caption>) => void; onRemove: () => void; onSetIn: () => void; onSetOut: () => void }) {
  return (
    <li id={`cap-${c.id}`} className={`cap-row ${active ? 'on' : ''}`}>
      <div className="cap-times"><button className="link mono" onClick={onSeek}>{tc(c.startTicks)}</button><span className="dim">→</span><span className="mono dim">{tc(c.endTicks)}</span>
        <span className="spacer" /><button className="btn-icon" title="Set start to playhead" onClick={onSetIn}>⟦</button><button className="btn-icon" title="Set end to playhead" onClick={onSetOut}>⟧</button><button className="btn-icon" title="Remove" onClick={onRemove}>✕</button></div>
      <textarea rows={2} value={c.text} onChange={e => onChange({ text: e.target.value })} onKeyDown={e => e.stopPropagation()} />
    </li>
  );
}
