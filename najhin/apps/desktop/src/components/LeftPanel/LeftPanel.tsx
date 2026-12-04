/**
 * Camtasia-style left panel: vertical tab rail + content.
 * Tabs: Media Bin · Recorder · Library · Annotations · Transitions · Behaviors · Animations · Cursor FX · Visual FX · Audio FX · Captions
 * The rail is scrollable; `najhin:open-tab` lets other panels jump here (e.g. "tune in Visual FX").
 */
import { useEffect, useState } from 'react';
import { MediaBin } from './MediaBin';
import { LibraryTab } from './LibraryTab';
import { AnnotationsTab } from './AnnotationsTab';
import { TransitionsTab } from './TransitionsTab';
import { BehaviorsTab } from './BehaviorsTab';
import { AnimationsTab } from './AnimationsTab';
import { AudioFxTab } from './AudioFxTab';
import { CursorFxTab } from './CursorFxTab';
import { VisualFxTab } from './VisualFxTab';
import { CaptionsTab } from './CaptionsTab';
import { RecorderTab } from './RecorderTab';

export type LeftTab = 'media' | 'recorder' | 'library' | 'annotations' | 'transitions' | 'behaviors' | 'animations' | 'cursorfx' | 'visualfx' | 'audiofx' | 'captions';

const TABS: { id: LeftTab; icon: string; label: string }[] = [
  { id: 'media', icon: '🗂', label: 'Media' },
  { id: 'recorder', icon: '⏺', label: 'Recorder' },
  { id: 'library', icon: '📚', label: 'Library' },
  { id: 'annotations', icon: '💬', label: 'Annotations' },
  { id: 'transitions', icon: '⧉', label: 'Transitions' },
  { id: 'behaviors', icon: '✨', label: 'Behaviors' },
  { id: 'animations', icon: '🎯', label: 'Animations' },
  { id: 'cursorfx', icon: '🖱', label: 'Cursor FX' },
  { id: 'visualfx', icon: '🪄', label: 'Visual FX' },
  { id: 'audiofx', icon: '🎚', label: 'Audio FX' },
  { id: 'captions', icon: '🔤', label: 'Captions' },
];

export function LeftPanel() {
  const [tab, setTab] = useState<LeftTab>('media');
  useEffect(() => { const h = (e: Event) => { const id = (e as CustomEvent).detail?.tab as LeftTab; if (TABS.some(t => t.id === id)) setTab(id); }; window.addEventListener('najhin:open-tab', h); return () => window.removeEventListener('najhin:open-tab', h); }, []);
  return (
    <aside id="left-panel" className="left-panel">
      <nav className="tab-rail" aria-label="Tools">
        {TABS.map(t => (
          <button key={t.id} className={`tab-btn ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)} title={t.label}>
            <span className="tab-ico">{t.icon}</span><span className="tab-lbl">{t.label}</span>
          </button>
        ))}
      </nav>
      <section className="tab-content">
        {tab === 'media' && <MediaBin />}
        {tab === 'recorder' && <RecorderTab />}
        {tab === 'library' && <LibraryTab />}
        {tab === 'annotations' && <AnnotationsTab />}
        {tab === 'transitions' && <TransitionsTab />}
        {tab === 'behaviors' && <BehaviorsTab />}
        {tab === 'animations' && <AnimationsTab />}
        {tab === 'cursorfx' && <CursorFxTab />}
        {tab === 'visualfx' && <VisualFxTab />}
        {tab === 'audiofx' && <AudioFxTab />}
        {tab === 'captions' && <CaptionsTab />}
      </section>
    </aside>
  );
}
