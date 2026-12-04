/**
 * Command registry + keyboard shortcuts (Camtasia defaults). Every menu item, toolbar button and
 * context-menu entry dispatches a *command id*; the Preferences → Shortcuts tab rebinds keys.
 *
 * Combo syntax: "Mod+Shift+S" — Mod = Ctrl on Windows/Linux, ⌘ on macOS. Single keys: "S", "Space", "Delete", "ArrowLeft".
 */
import { getPrefs } from './prefs';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export interface CommandDef { id: string; label: string; group: 'File' | 'Edit' | 'Timeline' | 'Playback' | 'Tools' | 'View' | 'Markers' | 'Tracks'; defaultKey?: string; icon?: string }

export const COMMANDS: CommandDef[] = [
  /* File */
  { id: 'file.new', label: 'New project', group: 'File', defaultKey: 'Mod+N', icon: '🆕' },
  { id: 'file.open', label: 'Open project…', group: 'File', defaultKey: 'Mod+O', icon: '📁' },
  { id: 'file.save', label: 'Save', group: 'File', defaultKey: 'Mod+S', icon: '💾' },
  { id: 'file.saveAs', label: 'Save as…', group: 'File', defaultKey: 'Mod+Shift+S' },
  { id: 'file.import', label: 'Import media…', group: 'File', defaultKey: 'Mod+I', icon: '📂' },
  { id: 'file.record', label: 'Record the screen', group: 'File', defaultKey: 'Mod+R', icon: '⏺' },
  { id: 'file.export', label: 'Export / Produce…', group: 'File', defaultKey: 'Mod+E', icon: '🚀' },
  { id: 'file.exportFrame', label: 'Export current frame as PNG', group: 'File', defaultKey: 'Mod+Shift+F' },
  { id: 'file.projectSettings', label: 'Project settings…', group: 'File', defaultKey: 'Mod+Shift+P', icon: '🎛' },
  { id: 'file.preferences', label: 'Preferences…', group: 'File', defaultKey: 'Mod+,', icon: '⚙' },
  /* Edit */
  { id: 'edit.undo', label: 'Undo', group: 'Edit', defaultKey: 'Mod+Z', icon: '↶' },
  { id: 'edit.redo', label: 'Redo', group: 'Edit', defaultKey: IS_MAC ? 'Mod+Shift+Z' : 'Mod+Y', icon: '↷' },
  { id: 'edit.cut', label: 'Cut', group: 'Edit', defaultKey: 'Mod+X', icon: '✁' },
  { id: 'edit.copy', label: 'Copy', group: 'Edit', defaultKey: 'Mod+C', icon: '⎘' },
  { id: 'edit.paste', label: 'Paste', group: 'Edit', defaultKey: 'Mod+V', icon: '📋' },
  { id: 'edit.duplicate', label: 'Duplicate', group: 'Edit', defaultKey: 'Mod+D', icon: '⧉' },
  { id: 'edit.delete', label: 'Delete', group: 'Edit', defaultKey: 'Delete', icon: '🗑' },
  { id: 'edit.rippleDelete', label: 'Ripple delete', group: 'Edit', defaultKey: 'Mod+Delete' },
  { id: 'edit.selectAll', label: 'Select all', group: 'Edit', defaultKey: 'Mod+A' },
  { id: 'edit.deselect', label: 'Deselect all', group: 'Edit', defaultKey: 'Mod+Shift+A' },
  { id: 'edit.group', label: 'Group selection (stitch)', group: 'Edit', defaultKey: 'Mod+G' },
  { id: 'clip.flipH', label: 'Flip horizontal (mirror)', group: 'Edit', defaultKey: 'Shift+H', icon: '⇋' },
  { id: 'clip.flipV', label: 'Flip vertical', group: 'Edit', defaultKey: 'Shift+V', icon: '⇅' },
  { id: 'clip.speedUp', label: 'Clip speed ×2', group: 'Edit', defaultKey: 'Shift+.', icon: '⏩' },
  { id: 'clip.speedDown', label: 'Clip speed ÷2', group: 'Edit', defaultKey: 'Shift+,', icon: '⏪' },
  { id: 'clip.speedReset', label: 'Clip speed 1×', group: 'Edit', defaultKey: 'Shift+0' },
  /* Timeline */
  { id: 'tl.split', label: 'Split at playhead', group: 'Timeline', defaultKey: 'S', icon: '✂' },
  { id: 'tl.splitAll', label: 'Split all tracks at playhead', group: 'Timeline', defaultKey: 'Mod+Shift+S' },
  { id: 'tl.trimIn', label: 'Trim start to playhead', group: 'Timeline', defaultKey: 'I' },
  { id: 'tl.trimOut', label: 'Trim end to playhead', group: 'Timeline', defaultKey: 'O' },
  { id: 'tl.ripple', label: 'Toggle ripple edit', group: 'Timeline', defaultKey: 'R', icon: '⇆' },
  { id: 'tl.snap', label: 'Toggle snapping', group: 'Timeline', defaultKey: 'N', icon: '🧲' },
  { id: 'tl.rangeIn', label: 'Set range start', group: 'Timeline', defaultKey: '[' },
  { id: 'tl.rangeOut', label: 'Set range end', group: 'Timeline', defaultKey: ']' },
  { id: 'tl.rangeClear', label: 'Clear range', group: 'Timeline', defaultKey: 'Mod+Shift+X' },
  { id: 'tl.rangeDelete', label: 'Delete range', group: 'Timeline', defaultKey: 'Shift+Delete' },
  { id: 'tl.rangeSelect', label: 'Select clips in range', group: 'Timeline', defaultKey: 'Mod+Shift+R' },
  { id: 'tl.zoomIn', label: 'Zoom in timeline', group: 'Timeline', defaultKey: 'Mod+=' },
  { id: 'tl.zoomOut', label: 'Zoom out timeline', group: 'Timeline', defaultKey: 'Mod+-' },
  { id: 'tl.zoomFit', label: 'Zoom to fit', group: 'Timeline', defaultKey: 'Mod+0' },
  { id: 'tl.addTrack', label: 'Add video track', group: 'Tracks', defaultKey: 'Mod+Shift+T' },
  /* Playback */
  { id: 'play.toggle', label: 'Play / Pause', group: 'Playback', defaultKey: 'Space', icon: '▶' },
  { id: 'play.stop', label: 'Stop (return to range start)', group: 'Playback', defaultKey: 'Mod+Alt+Space' },
  { id: 'play.prevFrame', label: 'Previous frame', group: 'Playback', defaultKey: 'ArrowLeft' },
  { id: 'play.nextFrame', label: 'Next frame', group: 'Playback', defaultKey: 'ArrowRight' },
  { id: 'play.prev10', label: 'Back 10 frames', group: 'Playback', defaultKey: 'Shift+ArrowLeft' },
  { id: 'play.next10', label: 'Forward 10 frames', group: 'Playback', defaultKey: 'Shift+ArrowRight' },
  { id: 'play.prevEdge', label: 'Previous clip edge', group: 'Playback', defaultKey: 'Mod+ArrowLeft' },
  { id: 'play.nextEdge', label: 'Next clip edge', group: 'Playback', defaultKey: 'Mod+ArrowRight' },
  { id: 'play.home', label: 'Go to start', group: 'Playback', defaultKey: 'Home' },
  { id: 'play.end', label: 'Go to end', group: 'Playback', defaultKey: 'End' },
  { id: 'play.loop', label: 'Toggle loop playback', group: 'Playback', defaultKey: 'L' },
  /* Markers */
  { id: 'mk.add', label: 'Add marker at playhead', group: 'Markers', defaultKey: 'M', icon: '🔖' },
  { id: 'mk.prev', label: 'Previous marker', group: 'Markers', defaultKey: 'Mod+[' },
  { id: 'mk.next', label: 'Next marker', group: 'Markers', defaultKey: 'Mod+]' },
  { id: 'mk.remove', label: 'Remove marker at playhead', group: 'Markers', defaultKey: 'Shift+M' },
  /* Tools */
  { id: 'tool.select', label: 'Edit / Select tool', group: 'Tools', defaultKey: 'V' },
  { id: 'tool.crop', label: 'Crop tool', group: 'Tools', defaultKey: 'C' },
  { id: 'tool.pan', label: 'Pan tool', group: 'Tools', defaultKey: 'H' },
  { id: 'tool.escape', label: 'Cancel / deselect / back to Edit tool', group: 'Tools', defaultKey: 'Escape' },
  /* View */
  { id: 'view.canvasFit', label: 'Canvas: shrink to fit', group: 'View', defaultKey: 'Mod+Shift+0' },
  { id: 'view.canvas100', label: 'Canvas: 100 %', group: 'View', defaultKey: 'Mod+1' },
  { id: 'view.toggleLeft', label: 'Toggle tools panel', group: 'View', defaultKey: 'Mod+Shift+L' },
  { id: 'view.toggleRight', label: 'Toggle properties panel', group: 'View', defaultKey: 'Mod+Shift+I' },
  { id: 'view.fullscreenPreview', label: 'Full-screen preview', group: 'View', defaultKey: 'F' },
  { id: 'view.shortcuts', label: 'Keyboard shortcuts…', group: 'View', defaultKey: 'Mod+/' },
];

export const commandById = Object.fromEntries(COMMANDS.map(c => [c.id, c])) as Record<string, CommandDef>;

/** Effective binding (user override → default). */
export function keyFor(id: string): string | undefined { return getPrefs().shortcuts[id] ?? commandById[id]?.defaultKey; }

/** Human label, e.g. "⌘⇧S" on mac / "Ctrl+Shift+S" elsewhere. */
export function prettyKey(combo?: string): string {
  if (!combo) return '';
  const parts = combo.split('+');
  const map: Record<string, string> = IS_MAC ? { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' } : { Mod: 'Ctrl', Shift: 'Shift', Alt: 'Alt', Ctrl: 'Ctrl' };
  const keyMap: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Delete: IS_MAC ? '⌫' : 'Del', Space: 'Space', Escape: 'Esc', Home: 'Home', End: 'End' };
  const out = parts.map(p => map[p] ?? keyMap[p] ?? p.toUpperCase());
  return IS_MAC ? out.join('') : out.join('+');
}

/** Normalize a KeyboardEvent into combo syntax so it can be compared against bindings. */
export function comboFromEvent(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (IS_MAC ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (IS_MAC && e.ctrlKey) parts.push('Ctrl');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  let k = e.key;
  if (k === ' ') k = 'Space';
  else if (k.length === 1) k = k.toUpperCase();
  // Shift on digits/punctuation yields other chars — use e.code for the "=" / "-" family
  if (e.code === 'Equal' || e.code === 'NumpadAdd') k = '=';
  if (e.code === 'Minus' || e.code === 'NumpadSubtract') k = '-';
  if (e.code === 'BracketLeft') k = '['; if (e.code === 'BracketRight') k = ']';
  if (e.code === 'Comma') k = ','; if (e.code === 'Slash') k = '/'; if (e.code === 'Period') k = '.';
  if (/^Digit\d$/.test(e.code)) k = e.code.slice(5);
  if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return '';
  parts.push(k);
  return parts.join('+');
}

/** Find the command bound to a key event (user overrides win; first match). */
/** Secondary bindings that are always accepted in addition to the primary key. */
const ALIASES: Record<string, string> = { 'Mod+Shift+Z': 'edit.redo', 'Mod+Y': 'edit.redo', 'Delete': 'edit.delete', 'Backspace': 'edit.delete' };

export function resolveCommand(e: KeyboardEvent): string | undefined {
  const combo = comboFromEvent(e); if (!combo) return;
  const user = getPrefs().shortcuts;
  for (const [id, key] of Object.entries(user)) if (key === combo) return id;
  // avoid firing a default whose key the user re-mapped elsewhere
  const taken = new Set(Object.values(user));
  for (const c of COMMANDS) if (c.defaultKey === combo && !user[c.id] && !taken.has(combo)) return c.id;
  // Cross-platform aliases users expect from other editors (only when the combo is not bound to something else)
  const alias = ALIASES[combo]; if (alias && !taken.has(combo)) return alias;
  return undefined;
}

/** Simple global dispatcher so any component can run a command (menus, toolbars, palette). */
type Handler = (id: string) => boolean | void;
const handlers = new Set<Handler>();
export function onCommand(h: Handler) { handlers.add(h); return () => { handlers.delete(h); }; }
export function runCommand(id: string) { for (const h of handlers) if (h(id) === true) return true; return false; }
