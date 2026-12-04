/**
 * Recorder panel (left rail) — quick launch + live status of the native desktop recorder.
 * Opens the full Recorder dialog; while a recording runs (even with the dialog closed, e.g. after F10 from
 * another app) it mirrors phase / clock / meters from `recording://event`, and lists recent sessions
 * found in the Media Bin ("Screen …" assets) for one-click re-insert.
 */
import { useEffect, useState } from 'react';
import type { CapturePermissions, RecordingEvent } from '@najhin/shared-types';
import { fmtBytes, fmtClock } from '@najhin/web-recorder';
import { native } from '../../bridge/native';
import { isNativeDesktop, runtimeLabel } from '../../runtime';
import { runCommand, keyFor, prettyKey } from '../../state/shortcuts';
import { usePrefs } from '../../state/prefs';
import { useDoc } from '../../hooks/useTimeline';
import { Meter } from '../Recorder/AudioPanel';

export function RecorderTab() {
  const prefs = usePrefs(); const assets = useDoc(p => p.assets);
  const nativeRec = native.hasNativeRecorder && isNativeDesktop;
  const [live, setLive] = useState<{ phase: 'recording' | 'paused' | 'finalizing'; recordedMs: number; elapsedMs: number; micDb: number; sysDb: number; bytes: number; frames: number } | null>(null);
  const [perms, setPerms] = useState<CapturePermissions | null>(null);
  useEffect(() => {
    if (!nativeRec) return;
    native.capturePermissions().then(setPerms).catch(() => {});
    native.recordingStatus().then(s => { if (s.phase !== 'idle') setLive({ phase: s.phase, recordedMs: s.recordedMs, elapsedMs: s.elapsedMs, micDb: -96, sysDb: -96, bytes: 0, frames: 0 }); }).catch(() => {});
    let un: (() => void) | undefined;
    native.onRecordingEvent((e: RecordingEvent) => {
      if (e.type === 'started') setLive({ phase: 'recording', recordedMs: 0, elapsedMs: 0, micDb: -96, sysDb: -96, bytes: 0, frames: 0 });
      else if (e.type === 'stats') setLive(l => l ? { ...l, recordedMs: e.recordedMs, elapsedMs: e.elapsedMs, micDb: e.micLevelDb, sysDb: e.sysLevelDb, bytes: e.bytes, frames: e.frames } : l);
      else if (e.type === 'paused') setLive(l => l ? { ...l, phase: 'paused' } : l);
      else if (e.type === 'resumed') setLive(l => l ? { ...l, phase: 'recording' } : l);
      else if (e.type === 'finalizing') setLive(l => l ? { ...l, phase: 'finalizing' } : l);
      else if (e.type === 'stopped') setLive(null);
    }).then(u => { un = u; });
    return () => un?.();
  }, [nativeRec]);

  const recent = Object.values(assets).filter(a => /^Screen |^Camera |^Voice /.test(a.name)).slice(-6).reverse();
  return (
    <div className="tab-pane recorder-tab" id="recorder-tab">
      <header className="pane-head"><h4>⏺ Recorder</h4><span className="dim">{nativeRec ? `${perms?.platform === 'macos' ? 'ScreenCaptureKit' : 'Windows.Graphics.Capture'} · FFmpeg` : runtimeLabel}</span></header>
      <div className="recorder-launch">
        <button className="btn primary big" id="recorder-open" onClick={() => runCommand('file.record')} disabled={!!live}><span className="rec-dot" /> {live ? 'Recording in progress' : 'Record the screen'} <span className="dim">{prettyKey(keyFor('file.record'))}</span></button>
        <div className="recorder-quick">
          <button className="btn small" onClick={() => { window.dispatchEvent(new CustomEvent('najhin:open-recorder', { detail: { mode: 'screen' } })); }} disabled={!!live}>🖥 Screen</button>
          <button className="btn small" onClick={() => { window.dispatchEvent(new CustomEvent('najhin:open-recorder', { detail: { mode: 'camera' } })); }} disabled={!!live}>📷 Camera</button>
          <button className="btn small" onClick={() => { window.dispatchEvent(new CustomEvent('najhin:open-recorder', { detail: { mode: 'mic' } })); }} disabled={!!live}>🎙 Voice-over</button>
        </div>
      </div>

      {live && (
        <section className="recorder-live" aria-live="polite">
          <div className="rec-badge"><span className={`rec-dot ${live.phase === 'paused' ? 'paused' : ''}`} />{live.phase === 'paused' ? 'PAUSED' : live.phase === 'finalizing' ? 'FINALISING' : 'REC'} <b>{fmtClock(live.recordedMs)}</b></div>
          <div className="dim">{fmtBytes(live.bytes)} · {live.frames} frames</div>
          <Meter db={live.micDb} label="Microphone" icon="🎙" /><Meter db={live.sysDb} label="System audio" icon="🔊" />
          <div className="recorder-live-actions">
            <button className="btn small" onClick={() => (live.phase === 'paused' ? native.resumeRecording() : native.pauseRecording())} disabled={live.phase === 'finalizing'}>{live.phase === 'paused' ? '▶ Resume (F9)' : '❚❚ Pause (F9)'}</button>
            <button className="btn small primary" onClick={() => window.dispatchEvent(new CustomEvent('najhin:open-recorder'))}>Open recorder</button>
          </div>
        </section>
      )}

      <section className="recorder-facts">
        <h5>Defaults</h5>
        <ul className="kv">
          <li><span>Frame rate</span><b>{prefs.recFps} fps</b></li>
          <li><span>Countdown</span><b>{prefs.recCountdown ? `${prefs.recCountdown} s` : 'Off'}</b></li>
          <li><span>System audio</span><b>{prefs.recSystemAudio ? 'On' : 'Off'}</b></li>
          <li><span>Microphone</span><b>{prefs.recMic ? 'On' : 'Off'}</b></li>
          <li><span>Cursor</span><b>{prefs.recCursor ? 'Captured' : 'Hidden'}{prefs.recCursorTelemetry ? ' + telemetry' : ''}</b></li>
          <li><span>Save to</span><b title={prefs.defaultRecordingDir}>{prefs.defaultRecordingDir}</b></li>
        </ul>
        <button className="link" onClick={() => runCommand('file.preferences')}>Change in Preferences → Recorder</button>
      </section>

      {nativeRec && perms && (
        <section className="recorder-facts">
          <h5>Permissions</h5>
          <ul className="kv">
            <li><span>Screen</span><b className={perms.screen === 'denied' ? 'bad' : ''}>{perms.screen === 'not-required' ? 'Not required' : perms.screen}</b></li>
            <li><span>Microphone</span><b className={perms.microphone === 'denied' ? 'bad' : ''}>{perms.microphone}</b></li>
            <li><span>Capture API</span><b className={perms.apiAvailable ? '' : 'bad'}>{perms.apiAvailable ? 'Available' : 'Unavailable'}</b></li>
          </ul>
          {(perms.screen === 'denied' || perms.screen === 'prompt') && <button className="btn small" onClick={() => native.requestCapturePermissions().then(setPerms)}>Request access</button>}
        </section>
      )}

      <section className="recorder-facts">
        <h5>Hotkeys {nativeRec && <span className="dim">(global while recording)</span>}</h5>
        <ul className="kv"><li><span>Open recorder</span><b>{prettyKey(keyFor('file.record'))}</b></li>{nativeRec && <><li><span>Pause / resume</span><b>F9</b></li><li><span>Stop & add to timeline</span><b>F10</b></li></>}</ul>
      </section>

      {!!recent.length && (
        <section className="recorder-facts">
          <h5>Recent recordings</h5>
          <ul className="recorder-recent">{recent.map(a => <li key={a.id} title={a.path}><span>{a.kind === 'audio' ? '🎙' : '🎬'}</span><span className="name">{a.name}</span><span className="dim">{(a.durationTicks / 705_600_000).toFixed(1)} s</span></li>)}</ul>
          <p className="hint" style={{ padding: 0 }}>Drag them from the Media Bin onto the timeline; each recording also kept its own folder on disk (screen.mp4 · mic.wav · system.wav · recording.mp4).</p>
        </section>
      )}

      {!nativeRec && <p className="hint">You are in the {native.isWeb ? 'browser' : 'mobile'} runtime: screen capture goes through the browser picker (desktop browsers) or the system recorder (phones). The <b>Windows / macOS app</b> records displays, windows and custom regions natively with system-audio loopback and hardware H.264 — <a href="/#download" target="_blank" rel="noreferrer">download it</a>.</p>}
    </div>
  );
}
