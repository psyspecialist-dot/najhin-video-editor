/**
 * PWA install surface inside the editor.
 *  - Registers the service worker.
 *  - Captures `beforeinstallprompt` (Android / desktop Chrome-Edge) → one-tap "Install".
 *  - iOS Safari / browsers without the prompt → step-by-step "Add to Home Screen" sheet.
 *  - Forced open by `/app?install=1` (landing "Install app" buttons) via the `najhin:show-install` event.
 */
import { useEffect, useState } from 'react';
import { isMobileUA } from '../bridge/native';
import { webOnly } from '../runtime';

const standalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) && !(window as any).MSStream;
const isSafari = () => /Safari/.test(navigator.userAgent) && !/Chrome|CriOS|FxiOS|EdgiOS/.test(navigator.userAgent);

export function InstallBanner() {
  if (!webOnly.installBanner) return null; // standalone apps: no SW, no PWA prompt
  return <InstallBannerWeb />;
}

function InstallBannerWeb() {
  const [prompt, setPrompt] = useState<any>(null);
  const [show, setShow] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [installed, setInstalled] = useState(standalone());
  useEffect(() => {
    if (webOnly.serviceWorker && 'serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
    const h = (e: Event) => { e.preventDefault(); setPrompt(e); if (!standalone() && !sessionStorage.getItem('najhin:install-dismissed')) setShow(true); };
    window.addEventListener('beforeinstallprompt', h);
    const done = () => { setInstalled(true); setShow(false); setSheet(false); };
    window.addEventListener('appinstalled', done);
    const force = () => { setSheet(true); setShow(false); };
    window.addEventListener('najhin:show-install', force);
    if (!standalone() && !sessionStorage.getItem('najhin:install-dismissed') && isIOS()) setShow(true);
    return () => { window.removeEventListener('beforeinstallprompt', h); window.removeEventListener('appinstalled', done); window.removeEventListener('najhin:show-install', force); };
  }, []);
  const dismiss = () => { setShow(false); sessionStorage.setItem('najhin:install-dismissed', '1'); };
  const install = async () => {
    if (prompt) { await prompt.prompt(); const r = await prompt.userChoice; if (r.outcome === 'accepted') { setShow(false); setSheet(false); } return; }
    setSheet(true);
  };
  const ios = isIOS();
  const steps = installed ? ['Najhin is already installed on this device.']
    : ios ? (isSafari() ? ['Tap the Share button ⎙ (bottom of Safari).', 'Scroll down and tap “Add to Home Screen”.', 'Tap “Add” — Najhin opens full screen and appears in the Share sheet for videos.'] : ['Open this page in Safari (other iOS browsers cannot install web apps).', 'Tap Share ⎙ → “Add to Home Screen” → “Add”.'])
    : /Android/i.test(navigator.userAgent) ? ['Tap the ⋮ menu (top right of Chrome).', 'Choose “Install app” or “Add to Home screen”.', 'Confirm — Najhin appears in your app drawer and the Share sheet.']
    : ['Click the ⊕ install icon at the right end of the address bar (Chrome / Edge).', 'Or ⋮ menu → “Install Najhin…”. Safari 17+: File → Add to Dock.', 'Najhin then opens in its own window and handles .mp4/.mov files.'];

  return (<>
    {show && !sheet && (isMobileUA() || prompt) && (
      <div className="install-banner" role="dialog" aria-label="Install Najhin">
        <span className="logo">N</span>
        <div style={{ flex: 1 }}>
          <b>Install Najhin</b>
          <div className="dim">{ios ? 'Tap Share ⎙ then “Add to Home Screen” for full-screen editing & file sharing.' : 'Works offline, opens video files directly, appears in your app drawer.'}</div>
        </div>
        <button className="btn primary" onClick={install}>{prompt ? 'Install' : 'How to'}</button>
        <button className="btn-icon" onClick={dismiss} aria-label="Dismiss">✕</button>
      </div>
    )}
    {sheet && (
      <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setSheet(false); }}>
        <div className="modal sheet" role="dialog" aria-label="Install Najhin as an app" id="install-sheet">
          <header className="modal-head"><h3>{installed ? 'Najhin is installed' : 'Install Najhin as an app'}</h3><button className="btn-icon" onClick={() => setSheet(false)} aria-label="Close">✕</button></header>
          <div className="modal-body">
            {!installed && prompt && <button className="btn primary" onClick={install}>⬇ Install now</button>}
            <ol className="install-steps">{steps.map(s => <li key={s}>{s}</li>)}</ol>
            <p className="dim">Installed apps work offline, open video files directly and appear in the system Share sheet. Your media never leaves this device.</p>
            <div className="modal-foot"><button className="btn" onClick={() => setSheet(false)}>{installed ? 'Close' : 'Continue in the browser'}</button></div>
          </div>
        </div>
      </div>
    )}
  </>);
}
