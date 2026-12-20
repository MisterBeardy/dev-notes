// The widget's look: one constructable stylesheet adopted by the document (or, in a browser without those, one
// <style data-dev-notes> element), every rule under the `.dn-` prefix, every colour a custom property on the widget's
// own elements so a game's CSS is never touched and can restyle it on purpose. No inline script and no external font
// or picture.
//
// The accent follows the page when it asks: `--dev-notes-accent` (and `--dev-notes-on-accent`, the text on it) set on
// :root or any ancestor is inherited into the widget's own `--dn-accent`; mount({ accent }) sets it in a rule of this
// sheet instead. Left alone, it is the orange it always was.

export const STYLE = `
.dn-dock, .dn-box, .dn-toast {
  --dn-bg: #1d1f24;
  --dn-surface: #272a31;
  --dn-text: #eceef2;
  --dn-muted: #a6abb6;
  --dn-border: #3a3e47;
  --dn-accent: var(--dev-notes-accent, #e8913a);
  --dn-on-accent: var(--dev-notes-on-accent, #1d1f24);
  --dn-danger: #ff8a80;
  --dn-radius: 8px;
  --dn-font: system-ui, -apple-system, "Segoe UI", sans-serif;
  --dn-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
  font: 14px/1.4 var(--dn-font);
  color: var(--dn-text);
  box-sizing: border-box;
}
.dn-dock *, .dn-box *, .dn-toast * { box-sizing: border-box; font: inherit; }
.dn-dock {
  position: fixed;
  left: 12px;
  bottom: 12px;
  z-index: 2147483646;
  pointer-events: none;
}
.dn-dock.dn-at-bottom-right { left: auto; right: 12px; }
.dn-dock.dn-at-top-left { bottom: auto; top: 12px; }
.dn-dock.dn-at-top-right { left: auto; right: 12px; bottom: auto; top: 12px; }
.dn-dock > * { pointer-events: auto; }
.dn-toast {
  position: fixed;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100vw - 24px);
  pointer-events: none;
  z-index: 2147483646;
}
.dn-btn {
  appearance: none;
  border: 1px solid var(--dn-border);
  border-radius: var(--dn-radius);
  background: var(--dn-surface);
  color: var(--dn-text);
  padding: 6px 12px;
  cursor: pointer;
  line-height: 1.2;
}
.dn-btn:hover:not(:disabled) { border-color: var(--dn-muted); }
.dn-btn:focus-visible { outline: 2px solid var(--dn-accent); outline-offset: 2px; }
.dn-btn:disabled { opacity: 0.55; cursor: default; }
.dn-btn-primary { background: var(--dn-accent); border-color: var(--dn-accent); color: var(--dn-on-accent); font-weight: 600; }
.dn-btn-ghost { background: transparent; }
.dn-dock .dn-btn { opacity: 0.8; padding: 4px 10px; font-size: 12px; }
.dn-dock .dn-btn:hover { opacity: 1; }
/* Read by screen readers, never seen (the usual visually-hidden pattern). */
.dn-said {
  position: fixed !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  overflow: hidden !important;
  clip: rect(0 0 0 0) !important;
  clip-path: inset(50%) !important;
  white-space: nowrap !important;
  border: 0 !important;
}
.dn-sent {
  margin: 0;
  padding: 6px 12px;
  border-radius: var(--dn-radius);
  background: var(--dn-surface);
  border: 1px solid var(--dn-border);
}
.dn-box {
  width: min(560px, calc(100vw - 32px));
  max-height: calc(100vh - 32px);
  overflow: auto;
  padding: 16px;
  border: 1px solid var(--dn-border);
  border-radius: 12px;
  background: var(--dn-bg);
}
.dn-box::backdrop { background: rgb(0 0 0 / 0.45); }
.dn-head { display: flex; align-items: baseline; gap: 12px; margin: 0 0 12px; }
.dn-title { margin: 0; font-size: 16px; font-weight: 600; }
.dn-where { color: var(--dn-muted); font-family: var(--dn-mono); font-size: 12px; overflow-wrap: anywhere; }
.dn-thumb {
  display: block;
  width: 100%;
  max-height: 240px;
  object-fit: contain;
  margin: 0 0 12px;
  border: 1px solid var(--dn-border);
  border-radius: var(--dn-radius);
  background: var(--dn-surface);
}
.dn-noshot { margin: 0 0 12px; color: var(--dn-muted); }
.dn-label { display: block; margin: 0 0 6px; font-weight: 600; }
.dn-text {
  display: block;
  width: 100%;
  min-height: 72px;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--dn-border);
  border-radius: var(--dn-radius);
  background: var(--dn-surface);
  color: var(--dn-text);
}
.dn-text:focus { outline: 2px solid var(--dn-accent); outline-offset: 1px; }
.dn-hint { margin: 8px 0 0; color: var(--dn-muted); font-size: 12px; }
.dn-error { margin: 8px 0 0; color: var(--dn-danger); }
.dn-acts { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin: 14px 0 0; }
`;
