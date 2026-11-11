import { html, Markup } from './markup.js';
import { cspHash } from './sha256.js';

/*
 * The live view: a page a person opens (in any browser that reaches the sign-in server, a phone
 * on the tailnet included) to drive the headless browser screw-bugs signs in with. It shows the
 * browser's frames and sends the person's pointer, wheel, keys and text back. Plain browser code:
 * the script is a fixed string, allowed by its hash alone; the page's values come as data
 * attributes. Nothing typed is kept by the page or the server; only the session is saved, when
 * the person presses Save.
 */

/**
 * The script of the live view, with no values of its own (they are data attributes), so its
 * hash is fixed. Frames come by long polling `frame?after=<seq>`; inputs go out in order, one
 * request at a time, mouse moves merged. `410` from any route means the sign-in ended.
 */
export const SIGN_IN_SCRIPT = /* js */ `(() => {
  'use strict';
  const base = location.pathname.replace(/\\/+$/, '');
  const $ = (id) => document.getElementById(id);
  const img = $('screen'), stage = $('stage'), kb = $('keys'), addr = $('addr'), note = $('note');
  let seq = 0, fw = 1280, fh = 800, over = false, saving = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const end = (text) => {
    over = true;
    document.body.classList.add('over');
    note.textContent = text;
  };

  const queue = [];
  // Inputs per request: under the server's limit (100, and 256 KB with text of up to 2000).
  const BATCH = 50;
  let sending = false;
  // Whether an input may not have reached the browser: Save then asks to check the page first.
  let lost = false;
  const flush = async () => {
    if (sending || over || queue.length === 0) return;
    sending = true;
    const batch = queue.splice(0, BATCH);
    try {
      const r = await fetch(base + '/input', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batch),
      });
      if (r.status === 410) end('This sign-in has ended. You can close this tab.');
      else if (!r.ok) lost = true;
    } catch {
      // It may or may not have been played; sending it again could type twice.
      lost = true;
      await sleep(500);
    }
    if (lost && !over) note.textContent = 'Some input may not have reached the browser; check the page shows what you expect.';
    sending = false;
    flush();
  };
  const send = (input) => {
    // Nothing more goes in once Save was pressed: the session is what the inputs before it made.
    if (saving || over) return;
    const last = queue[queue.length - 1];
    if (input.type === 'mouse' && input.kind === 'move' && last && last.type === 'mouse' && last.kind === 'move') queue[queue.length - 1] = input;
    else queue.push(input);
    flush();
  };

  const frames = async () => {
    while (!over) {
      try {
        const r = await fetch(base + '/frame?after=' + seq, { cache: 'no-store' });
        if (r.status === 410) return end('This sign-in has ended. You can close this tab.');
        if (r.status === 200) {
          const f = await r.json();
          seq = f.seq; fw = f.width; fh = f.height;
          img.src = 'data:image/jpeg;base64,' + f.jpeg;
          addr.textContent = f.url;
        } else if (r.status !== 204) await sleep(1000);
      } catch {
        await sleep(1000);
      }
    }
  };

  let sized;
  const resize = () => {
    clearTimeout(sized);
    sized = setTimeout(() => send({ type: 'viewport', width: Math.round(stage.clientWidth), height: Math.round(stage.clientHeight) }), 250);
  };
  addEventListener('resize', resize);

  const at = (e) => {
    const r = img.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - r.left) * fw) / Math.max(1, r.width)),
      y: Math.round(((e.clientY - r.top) * fh) / Math.max(1, r.height)),
    };
  };
  const button = (b) => (b === 1 ? 'middle' : b === 2 ? 'right' : 'left');
  let touch;
  img.addEventListener('contextmenu', (e) => e.preventDefault());
  img.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    kb.focus({ preventScroll: true });
    img.setPointerCapture(e.pointerId);
    const p = at(e);
    if (e.pointerType === 'mouse') send({ type: 'mouse', kind: 'down', ...p, button: button(e.button), clickCount: Math.min(3, Math.max(1, e.detail || 1)) });
    else touch = { x: e.clientX, y: e.clientY, moved: false };
  });
  img.addEventListener('pointermove', (e) => {
    const p = at(e);
    if (e.pointerType === 'mouse') return send({ type: 'mouse', kind: 'move', ...p });
    if (!touch) return;
    const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
    if (!touch.moved && Math.hypot(dx, dy) < 8) return;
    touch.moved = true;
    const scale = fw / Math.max(1, img.getBoundingClientRect().width);
    send({ type: 'wheel', ...p, dx: Math.round(-dx * scale), dy: Math.round(-dy * scale) });
    touch.x = e.clientX; touch.y = e.clientY;
  });
  img.addEventListener('pointerup', (e) => {
    const p = at(e);
    if (e.pointerType === 'mouse') return send({ type: 'mouse', kind: 'up', ...p, button: button(e.button), clickCount: Math.min(3, Math.max(1, e.detail || 1)) });
    if (touch && !touch.moved) {
      send({ type: 'mouse', kind: 'move', ...p });
      send({ type: 'mouse', kind: 'down', ...p, button: 'left', clickCount: 1 });
      send({ type: 'mouse', kind: 'up', ...p, button: 'left', clickCount: 1 });
    }
    touch = undefined;
  });
  img.addEventListener('pointercancel', () => { touch = undefined; });
  img.addEventListener('wheel', (e) => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? fh : 1;
    send({ type: 'wheel', ...at(e), dx: Math.round(e.deltaX * unit), dy: Math.round(e.deltaY * unit) });
  }, { passive: false });

  const ignored = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Unidentified', 'Dead', 'Process', 'Compose']);
  let composing = false;
  kb.addEventListener('compositionstart', () => { composing = true; });
  kb.addEventListener('compositionend', () => { composing = false; typed(); });
  kb.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || ignored.has(e.key)) return;
    // A character typed with AltGr (an @ on many European keyboards, where it also reports Ctrl
    // and Alt) or with Option on a Mac is text, not a shortcut: the box gets it as input.
    const altGraph = e.getModifierState && e.getModifierState('AltGraph');
    if (e.key.length === 1 && (altGraph || (e.altKey && !e.ctrlKey && !e.metaKey))) return;
    const command = e.ctrlKey || e.metaKey || e.altKey;
    // Pasting goes in as text, from the paste itself.
    if (command && e.key.toLowerCase() === 'v') return;
    if (e.key.length === 1 && !command) return;
    e.preventDefault();
    const modifiers = [e.altKey && 'Alt', e.ctrlKey && 'Control', e.metaKey && 'Meta', e.shiftKey && 'Shift'].filter(Boolean);
    send({ type: 'key', key: e.key, modifiers });
  });
  // The box always holds one invisible character, so a phone keyboard's Backspace (often only
  // keyCode 229 or 'Unidentified' on keydown) has something to delete, which shows below.
  const MARK = '\u200b';
  const reset = () => {
    kb.value = MARK;
    kb.setSelectionRange(1, 1);
  };
  const typed = () => {
    if (composing) return;
    const value = kb.value;
    const text = value.split(MARK).join('');
    if (!value.includes(MARK) && !text) send({ type: 'key', key: 'Backspace', modifiers: [] });
    if (text) send({ type: 'text', text: text.slice(0, 2000) });
    reset();
  };
  kb.addEventListener('beforeinput', (e) => {
    // Deleting, as keyboards that send no key for it say it: played as the key itself.
    const key = e.inputType === 'deleteContentBackward' ? 'Backspace' : e.inputType === 'deleteContentForward' ? 'Delete' : undefined;
    if (key === undefined || !e.cancelable) return;
    e.preventDefault();
    send({ type: 'key', key, modifiers: [] });
  });
  kb.addEventListener('input', typed);
  kb.addEventListener('focus', reset);
  reset();

  $('back').addEventListener('click', () => send({ type: 'nav', kind: 'back' }));
  $('reload').addEventListener('click', () => send({ type: 'nav', kind: 'reload' }));
  const post = async (route) => {
    const r = await fetch(base + '/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    return r;
  };
  /** Until every input already given has been played (or the sign-in ended). */
  const drained = async () => {
    while (!over && (sending || queue.length > 0)) await sleep(50);
  };
  $('save').addEventListener('click', async () => {
    if (saving || over) return;
    saving = true;
    document.body.classList.add('saving');
    note.textContent = 'Saving…';
    try {
      await drained();
      if (over) return;
      if (lost) {
        lost = false;
        saving = false;
        document.body.classList.remove('saving');
        note.textContent = 'Some input did not reach the browser, so nothing was saved yet. Check the page shows you signed in, then press Save sign-in again.';
        return;
      }
      const r = await post('save');
      if (r.ok) return end('Saved. You can close this tab; your coding agent can start the run again.');
      if (r.status === 410) return end('This sign-in has ended. You can close this tab.');
      note.textContent = 'Could not save: ' + (await r.text());
    } catch {
      note.textContent = 'Could not reach screw-bugs to save. Try again.';
    }
    saving = false;
    document.body.classList.remove('saving');
  });
  $('cancel').addEventListener('click', async () => {
    try { await post('cancel'); } catch {}
    end('Cancelled. Nothing was saved. You can close this tab.');
  });

  resize();
  frames();
})();`;

/** The live view's Content-Security-Policy: its own script, frames as data URLs, its own routes. */
export const SIGN_IN_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; " +
  `script-src ${cspHash(SIGN_IN_SCRIPT)}; connect-src 'self'; base-uri 'none'; ` +
  // Framing it is refused by the server's `X-Frame-Options`; a meta policy cannot say that.
  "form-action 'none'";

const signInStyles = /* css */ `
:root { --bg: #fafaf9; --fg: #1c1917; --muted: #57534e; --line: #d6d3d1; --accent: #1d4ed8; --accent-fg: #fff; --stage: #e7e5e4; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #1c1917; --fg: #f5f5f4; --muted: #a8a29e; --line: #44403c; --accent: #60a5fa; --accent-fg: #0c0a09; --stage: #0c0a09; } }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; background: var(--bg); color: var(--fg); font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
header { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--line); }
header h1 { margin: 0; font-size: 15px; font-weight: 600; }
header .about { color: var(--muted); }
header .spacer { flex: 1; }
button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-fg); font-weight: 600; }
.bar { display: flex; gap: 8px; align-items: center; padding: 6px 16px; border-bottom: 1px solid var(--line); min-width: 0; }
#addr { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-family: ui-monospace, monospace; font-size: 12px; }
#note { padding: 6px 16px; color: var(--muted); }
#stage { position: relative; flex: 1; min-height: 0; display: flex; align-items: flex-start; justify-content: center; background: var(--stage); overflow: hidden; }
#screen { max-width: 100%; max-height: 100%; touch-action: none; user-select: none; -webkit-user-select: none; cursor: default; }
#keys { position: absolute; left: 0; top: 0; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; resize: none; }
.over #stage, .over .bar, .over #save, .over #cancel { opacity: 0.4; pointer-events: none; }
.saving #stage, .saving .bar, .saving #save { opacity: 0.6; pointer-events: none; }
`;

/** Exactly the script its hash allows: no whitespace around it. */
const scriptTag = new Markup(`<script>${SIGN_IN_SCRIPT}</script>`);

/** The live view for signing in to the account `label`, which `about` describes. */
export const renderSignInPage = (account: {
  readonly label: string;
  readonly about: string | undefined;
  readonly origin: string;
}): string =>
  `<!doctype html>\n${html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="referrer" content="no-referrer" />
      <meta http-equiv="Content-Security-Policy" content="${SIGN_IN_CSP}" />
      <title>${`Sign in as ${account.label} · screw-bugs`}</title>
      <style>
        ${new Markup(signInStyles)}
      </style>
    </head>
    <body>
      <header>
        <h1>${`Sign in as ${account.label}`}</h1>
        ${account.about ? html`<span class="about">${account.about}</span>` : ''}
        <span class="spacer"></span>
        <button id="cancel" type="button">Cancel</button>
        <button id="save" type="button" class="primary">Save sign-in</button>
      </header>
      <div id="note">
        ${
          `Sign in to ${account.origin} below as this test user, then press Save sign-in. ` +
          'Only what this site gets (its cookies and storage) is kept; nothing you type is recorded.'
        }
      </div>
      <div class="bar">
        <button id="back" type="button" aria-label="Back">←</button>
        <button id="reload" type="button" aria-label="Reload">↻</button>
        <span id="addr"></span>
      </div>
      <div id="stage">
        <img id="screen" alt="The browser screw-bugs signs in with" draggable="false" />
        <textarea
          id="keys"
          aria-label="Keyboard input"
          autocapitalize="off"
          autocomplete="off"
          spellcheck="false"
        ></textarea>
      </div>
      ${scriptTag}
    </body>
  </html>`}`;
