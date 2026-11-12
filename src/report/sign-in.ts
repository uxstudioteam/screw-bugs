import {
  brandMark,
  favicon,
  html,
  icon as icon_,
  Markup,
  REPO_URL,
  SITE_URL,
  webFonts,
} from './markup.js';
import { GITHUB_MARK } from './logos.js';
import { styles } from './styles.js';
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
 * Rive's web runtime (its canvas renderer without text and audio, which the animation does not
 * use), on jsDelivr at an exact version: the script, taken only with `RIVE_JS_SRI`, and its
 * WebAssembly, which the script fetches.
 */
export const RIVE_RUNTIME = 'https://cdn.jsdelivr.net/npm/@rive-app/canvas-lite@2.48.0/';

/** The runtime script's Subresource Integrity hash: any other script at that URL is refused. */
export const RIVE_JS_SRI =
  'sha384-KKLeoe6TCJ0x8AYfmSeeOfpT6u1rpxnG6clu8dKuLNqMImJV40kWrCVhTU7lmcNg';

/**
 * The animation the page plays (the bug kicks a lock open when the person starts), on screw-bugs'
 * CDN, which allows any page to fetch it. The page is the same without it when it cannot load.
 */
export const SIGN_IN_ANIMATION = 'https://static.screwbugs.dev/animations/auth-required.riv';

/**
 * The script of the live view, with no values of its own (they are data attributes), so its
 * hash is fixed. Frames come by long polling `frame?after=<seq>`; inputs go out in order, one
 * request at a time, mouse moves merged. `410` from any route means the sign-in ended.
 */
export const SIGN_IN_SCRIPT = /* js */ `(() => {
  'use strict';
  const RIVE = '${RIVE_RUNTIME}', RIVE_JS_SRI = '${RIVE_JS_SRI}', ANIMATION = '${SIGN_IN_ANIMATION}';
  // The animation's state while the bug waits by the lock (its \`kick\` trigger works only then),
  // and how long after the kick the bug has run off, when the browser shows (at most
  // \`KICK_WAIT_MAX\` after the person started, however long the bug took to reach the lock).
  const WAITING = 'Wait (idle)', KICK_MS = 2300, KICK_WAIT_MAX = 6000;
  const base = location.pathname.replace(/\\/+$/, '');
  const $ = (id) => document.getElementById(id);
  const img = $('screen'), stage = $('stage'), kb = $('keys'), addr = $('addr'), note = $('note');
  let seq = 0, fw = 1280, fh = 800, over = false, saving = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const end = (text) => {
    over = true;
    document.body.classList.add('over');
    note.textContent = text;
    $('ended').textContent = text;
  };
  const GONE = 'This sign-in has ended (it closes after 15 minutes without use), so nothing was saved. Ask your coding agent to start its job again for a new link.';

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
    let failures = 0;
    while (!over) {
      try {
        const r = await fetch(base + '/frame?after=' + seq, { cache: 'no-store' });
        failures = 0;
        if (r.status === 410) return end('This sign-in has ended. You can close this tab.');
        if (r.status === 200) {
          const f = await r.json();
          seq = f.seq; fw = f.width; fh = f.height;
          img.src = 'data:image/jpeg;base64,' + f.jpeg;
          addr.textContent = f.url;
        } else if (r.status !== 204) await sleep(1000);
      } catch {
        // Its server is gone (it ended, or the agent's process stopped): say so rather than wait.
        if (++failures >= 3) return end(GONE);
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

  // The theme: light, dark or the system's, in turn, as on screw-bugs Cloud's menu bar; the button
  // shows the current one (the reports' tokens follow \`data-theme\`).
  const root = document.documentElement, themes = ['light', 'dark', 'system'];
  const names = { light: 'Light theme', dark: 'Dark theme', system: 'Theme from system' };
  $('theme').addEventListener('click', (e) => {
    const now = themes.indexOf(root.dataset.theme || 'system');
    const theme = themes[(now + 1) % themes.length], after = themes[(now + 2) % themes.length];
    root.dataset.theme = theme;
    e.currentTarget.setAttribute('aria-label', names[theme] + '. Switch to ' + names[after].toLowerCase());
    e.currentTarget.title = names[theme];
  });

  // The animation: the bug waits by a lock, and kicks it open when the person starts. It plays
  // with Rive's runtime from its CDN (taken only with the hash it was published with) and the file
  // from screw-bugs' CDN. Without either, or where the person prefers less motion, the page is the
  // same without it.
  const art = $('art');
  // \`instance\` from when it is made, \`rive\` once its file loaded; \`stopped\` once the art is gone
  // for good (it failed, or the person started), so nothing that loads later plays.
  let instance, rive, observer, stopped = false, waiting = false, onWaiting;
  const noArt = () => {
    stopped = true;
    if (art) art.hidden = true;
    if (observer) observer.disconnect();
    try {
      if (instance) instance.cleanup();
    } catch {}
    instance = rive = observer = undefined;
  };
  if (art && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const runtime = document.createElement('script');
    runtime.src = RIVE + 'rive.js';
    runtime.integrity = RIVE_JS_SRI;
    runtime.crossOrigin = 'anonymous';
    runtime.onerror = noArt;
    runtime.onload = () => {
      if (stopped) return;
      try {
        const R = window.rive;
        // The runtime is pinned, so the state changes it still gives are what this relies on.
        R.Rive.suppressDeprecationWarnings = ['state-change-events'];
        R.RuntimeLoader.setWasmUrl(RIVE + 'rive.wasm');
        R.RuntimeLoader.setWasmFallbackUrl(RIVE + 'rive_fallback.wasm');
        const canvas = art.querySelector('canvas');
        const r = new R.Rive({
          src: ANIMATION,
          canvas,
          autoplay: true,
          stateMachine: 'Main',
          // Binds the file's view model, whose \`kick\` trigger starts the kick.
          autoBind: true,
          layout: new R.Layout({ fit: R.Fit.Contain, alignment: R.Alignment.Center }),
          onLoad: () => {
            if (stopped) return;
            r.resizeDrawingSurfaceToCanvas();
            rive = r;
          },
          onLoadError: noArt,
          onStateChange: (e) => {
            for (const name of [].concat(e.data || [])) {
              if (name === WAITING) waiting = true;
              else if (name === 'Arrive' || name === 'Kick') waiting = false;
            }
            if (waiting && onWaiting) onWaiting();
          },
        });
        instance = r;
        observer = new ResizeObserver(() => rive && rive.resizeDrawingSurfaceToCanvas());
        observer.observe(canvas);
      } catch {
        noArt();
      }
    };
    document.head.appendChild(runtime);
  } else noArt();
  /** Plays the kick (once the bug waits by the lock), resolving when the bug has run off. */
  const kick = () =>
    new Promise((done) => {
      if (!rive) return done();
      const cap = setTimeout(done, KICK_WAIT_MAX);
      onWaiting = () => {
        onWaiting = undefined;
        try {
          rive.viewModelInstance.trigger('kick').trigger();
        } catch {
          clearTimeout(cap);
          return done();
        }
        setTimeout(() => {
          clearTimeout(cap);
          done();
        }, KICK_MS);
      };
      if (waiting) onWaiting();
    });

  // The explainer comes first; the browser shows (and its frames start) once the person starts.
  let starting = false;
  $('start').addEventListener('click', async () => {
    if (starting || over) return;
    starting = true;
    $('start').setAttribute('aria-disabled', 'true');
    // Reading this takes no requests, so the sign-in may have ended meanwhile.
    try {
      const r = await fetch(base + '/status', { cache: 'no-store' });
      if (!r.ok) return end(GONE);
    } catch {
      return end(GONE);
    }
    await kick();
    noArt();
    if (over) return;
    document.body.classList.remove('intro');
    resize();
    frames();
  });
})();`;

/**
 * The live view's Content-Security-Policy: its own script, frames and icons as data URLs, its own
 * routes, Google Fonts as the reports load them (`webFonts`), Rive's runtime from its exact folder
 * on jsDelivr (its script and WebAssembly, which needs `wasm-unsafe-eval` to run) and the
 * animation it plays (`SIGN_IN_ANIMATION`).
 */
export const SIGN_IN_CSP =
  "default-src 'none'; img-src data:; font-src https://fonts.gstatic.com; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; " +
  `script-src ${cspHash(SIGN_IN_SCRIPT)} ${RIVE_RUNTIME}rive.js 'wasm-unsafe-eval'; ` +
  `connect-src 'self' ${RIVE_RUNTIME} ${SIGN_IN_ANIMATION}; base-uri 'none'; ` +
  // Framing it is refused by the server's `X-Frame-Options`; a meta policy cannot say that.
  "form-action 'none'";

/** The sign-in page's own styles, on the reports' tokens and type scale (`styles`). */
const signInStyles = /* css */ `
html, body { height: 100%; }
body { display: flex; flex-direction: column; background: var(--bg); }
.top { grid-template-columns: 1fr auto 1fr; padding: 0 24px; }
.top .what { justify-self: center; white-space: nowrap; }
.pill { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 16px; border: 0; border-radius: 999px; font: var(--t-control); cursor: pointer; }
.pill.primary { background: var(--accent); color: var(--on-accent); font-weight: 500; }
.pill.primary:hover { filter: brightness(.95); }
.pill.quiet { background: var(--subtle); color: var(--text); }
.pill.quiet:hover { background: var(--subtle-hover); }
.app-icon { display: grid; place-items: center; flex: none; overflow: hidden; border-radius: 6px; background: var(--subtle); color: var(--muted); font: var(--t-small-strong); text-transform: uppercase; }
.app-icon img { width: 100%; height: 100%; object-fit: contain; }

/* The explainer: the animation beside a card that says what is about to happen. */
/* The menu bar of screw-bugs Cloud's landing page, without Sign in: see-through, its two ends in
   frosted capsules, in the landing's own colors (\`--l-*\`, which differ a little from the reports'). */
.intro-only.top { --l-text: #303030; --l-muted: #636363; --l-icon: #000000; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) .intro-only.top { --l-text: #eceeec; --l-muted: #afb5ad; --l-icon: #eceeec; } }
:root[data-theme="dark"] .intro-only.top { --l-text: #eceeec; --l-muted: #afb5ad; --l-icon: #eceeec; }
.intro-only.top { display: flex; justify-content: space-between; gap: 8px; height: 56px; padding: 0 12px; background: transparent; font: 600 13px/16px var(--sans); letter-spacing: -0.03em; color: var(--l-text); }
.capsule { display: flex; align-items: center; height: 40px; box-sizing: border-box; border-radius: 999px; background: color-mix(in srgb, var(--bg) 70%, transparent); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
.intro-only .brand { gap: 8px; padding: 0 16px 0 12px; white-space: nowrap; }
.intro-only .brand:hover { color: inherit; }
.intro-only .bug { width: 24px; height: 24px; }
.intro-only .ends { flex: none; gap: 6px; padding: 4px 4px 4px 12px; }
.intro-only .gh { display: inline-flex; align-items: center; gap: 6px; font: 400 12px/16px var(--mono); letter-spacing: -0.038em; color: inherit; text-decoration: underline; text-underline-offset: 2px; }
.intro-only .gh:hover { color: var(--l-muted); }
.intro-only .gh .logo { width: 16px; height: 16px; }
.intro-only .gh .logo path { fill: var(--l-icon); }
.intro-only .gh .repo { display: none; }
@media (min-width: 400px) { .intro-only .ends { gap: 8px; } }
@media (min-width: 640px) { .intro-only .gh .repo { display: inline; } }
@media (min-width: 768px) { .intro-only.top { height: 72px; padding: 0 32px; } .intro-only .ends { gap: 12px; } }
#theme { display: grid; place-items: center; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 999px; background: none; color: var(--l-text); cursor: pointer; }
#theme:hover { background: color-mix(in srgb, var(--l-text) 8%, transparent); }
#theme .t-light, #theme .t-dark, :root[data-theme="light"] #theme .t-system, :root[data-theme="dark"] #theme .t-system { display: none; }
:root[data-theme="light"] #theme .t-light, :root[data-theme="dark"] #theme .t-dark { display: block; }
#intro { display: none; }
.intro #intro { display: flex; flex: 1; align-items: center; justify-content: center; gap: 40px; padding: 24px 24px 88px; overflow: auto; }
.intro .live { display: none !important; }
.art { flex: none; width: 400px; aspect-ratio: 600 / 386; }
.art canvas { display: block; width: 100%; height: 100%; }
.card { flex: none; box-sizing: border-box; width: 378px; max-width: 100%; padding: 44px 64px 40px; border: 1px solid var(--border); border-radius: 28px; background: var(--panel); }
.card h1 { margin: 0 0 28px; font: 700 24px/30px var(--sans); letter-spacing: -0.7px; text-align: center; }
.card p { margin: 0 0 21px; font: var(--t-body-lg); color: var(--muted); }
.card .app { margin: 52px 0 0; text-align: center; }
.card .app-line { display: inline-flex; align-items: center; gap: 8px; max-width: 100%; }
.card .app-icon { width: 22px; height: 22px; }
.card .app-line strong { min-width: 0; font: var(--t-heading-sm); color: var(--text); overflow-wrap: anywhere; }
.card .app-title { margin: 6px 0 0; font: var(--t-small); color: var(--muted); overflow-wrap: anywhere; }
.card .go { display: flex; justify-content: center; margin-top: 36px; }
#start { height: 40px; padding: 0 20px 0 24px; gap: 10px; font: var(--t-body-lg); font-weight: 500; }
#start[aria-disabled="true"] { cursor: default; filter: none; }
#ended { display: none; margin: 36px 0 0; font: var(--t-body); color: var(--text); text-align: center; }
.intro.over .card .go { display: none; }
.intro.over #ended { display: block; }
body:not(.intro) .intro-only { display: none; }
/* The card's entrance, once per page: it rises in, then what it says follows in reading order.
   Opacity and transform only, from the styles' resting state (so without animations the card is
   simply there); a CSS animation, so it stays smooth while Rive's runtime loads. The reports'
   reduced-motion rule turns it off. */
.card { --ease-out: cubic-bezier(0.23, 1, 0.32, 1); animation: card-in 400ms var(--ease-out) both; }
.card > * { animation: card-part-in 300ms var(--ease-out) both; }
.card > :nth-child(1) { animation-delay: 100ms; }
.card > :nth-child(2) { animation-delay: 150ms; }
.card > :nth-child(3) { animation-delay: 200ms; }
.card > :nth-child(4) { animation-delay: 250ms; }
.card > :nth-child(5) { animation-delay: 300ms; }
@keyframes card-in { from { opacity: 0; transform: translateY(12px) scale(0.97); } }
@keyframes card-part-in { from { opacity: 0; transform: translateY(8px); } }
/* The bug kicks the lock in place of a still: where the person prefers less motion, none. */
@media (prefers-reduced-motion: reduce) { .art { display: none; } }

/* The live view: the browser, its controls and Save. */
.live.top .who { display: inline-flex; align-items: center; gap: 10px; min-width: 0; justify-self: start; font: var(--t-body); color: var(--text); }
.live.top .who .app-icon { width: 24px; height: 24px; }
.live.top .who span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live.top .who .about { color: var(--muted); }
.live.top .acts { justify-self: end; display: inline-flex; gap: 8px; }
#note { padding: 0 24px 10px; font: var(--t-small); color: var(--muted); text-align: center; }
.bar { display: flex; gap: 6px; align-items: center; margin: 0 24px 12px; padding: 4px; border-radius: 999px; background: var(--subtle); min-width: 0; }
.bar button { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 999px; background: none; color: var(--muted); cursor: pointer; }
.bar button:hover { color: var(--text); background: var(--subtle-hover); }
#addr { flex: 1; min-width: 0; padding-right: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: var(--t-mono); color: var(--muted); }
#stage { position: relative; flex: 1; min-height: 0; display: flex; align-items: flex-start; justify-content: center; background: var(--bg-2); border-top: 1px solid var(--border); overflow: hidden; }
#screen { max-width: 100%; max-height: 100%; touch-action: none; user-select: none; -webkit-user-select: none; cursor: default; }
#keys { position: absolute; left: 0; top: 0; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; resize: none; }
.over #stage, .over .bar, .over #save, .over #cancel { opacity: .4; pointer-events: none; }
.saving #stage, .saving .bar, .saving #save { opacity: .6; pointer-events: none; }
@media (max-width: 860px) {
  .intro #intro { flex-direction: column; justify-content: flex-start; gap: 24px; padding: 8px 24px 40px; }
  .art { width: min(240px, 100%); }
}
@media (max-width: 640px) {
  .top { padding: 0 24px; }
  .top .what, .live.top .who .about { display: none; }
  .live.top { grid-template-columns: 1fr auto; }
  .card { width: 100%; padding: 44px 46px 40px; }
  .bar { margin: 0 16px 10px; }
  #note { padding: 0 16px 8px; }
}
`;

/** The project on GitHub, as the menu bar names it: `owner/name`. */
const REPO = REPO_URL.replace('https://github.com/', '');

/** Exactly the script its hash allows: no whitespace around it. */
const scriptTag = new Markup(`<script>${SIGN_IN_SCRIPT}</script>`);

/** The app's icon, or the first letter of its host where it has none. */
const appIcon = (icon: string | undefined, host: string) =>
  icon
    ? html`<span class="app-icon"><img src="${icon}" alt="" /></span>`
    : html`<span class="app-icon" aria-hidden="true">${host.charAt(0)}</span>`;

/**
 * The live view for signing in to the account `label`, which `about` describes, at the app that
 * `site` names (its title and icon as the sign-in browser read them; its host alone without).
 * First a card that says what happens, beside the animation (`SIGN_IN_ANIMATION`), then the
 * browser.
 */
export const renderSignInPage = (account: {
  readonly label: string;
  readonly about: string | undefined;
  readonly origin: string;
  readonly site?: { readonly title: string | undefined; readonly icon: string | undefined };
}): string => {
  const title = account.site?.title;
  // Only an image data URL: anything else is never put in the page.
  const icon = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/.test(account.site?.icon ?? '')
    ? account.site?.icon
    : undefined;
  const host = URL.parse(account.origin)?.host ?? account.origin;
  return `<!doctype html>\n${html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="referrer" content="no-referrer" />
      <meta http-equiv="Content-Security-Policy" content="${SIGN_IN_CSP}" />
      <title>${`Sign in to ${host} as ${account.label} · screw-bugs`}</title>
      ${icon ? html`<link rel="icon" href="${icon}" />` : favicon} ${webFonts}
      <style>
        ${new Markup(styles + signInStyles)}
      </style>
    </head>
    <body class="intro">
      <header class="top intro-only">
        <a class="brand capsule" href="${SITE_URL}" target="_blank" rel="noopener noreferrer"
          >${brandMark}screw bugs</a
        >
        <nav class="ends capsule" aria-label="Links">
          <a
            class="gh"
            href="${REPO_URL}"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="${`${REPO} on GitHub`}"
            >${new Markup(GITHUB_MARK)}<span class="repo">${REPO}</span></a
          >
          <button
            id="theme"
            type="button"
            aria-label="Theme from system. Switch to light theme"
            title="Theme from system"
          >
            <span class="t-system">${icon_('monitor', { size: 16 })}</span
            ><span class="t-light">${icon_('sun', { size: 16 })}</span
            ><span class="t-dark">${icon_('moon', { size: 16 })}</span>
          </button>
        </nav>
      </header>
      <main id="intro">
        <div id="art" class="art" aria-hidden="true"><canvas></canvas></div>
        <section class="card" aria-labelledby="intro-title">
          <h1 id="intro-title">Sign-in required</h1>
          <p>This website requires you to sign in with an existing user.</p>
          <p>
            Your session will be saved only to your machine, so next time you won't have to log in
            (until the session expires).
          </p>
          <div class="app">
            <span class="app-line">${appIcon(icon, host)}<strong>${host}</strong></span>
            ${title === undefined ? '' : html`<p class="app-title">${title}</p>`}
          </div>
          <div class="go">
            <button id="start" type="button" class="pill primary">
              Sign in with a test user ${icon_('arrow-right', { size: 18 })}
            </button>
          </div>
          <p id="ended" role="status"></p>
        </section>
      </main>
      <header class="top live">
        <span class="who"
          >${appIcon(icon, host)}<span>${`Sign in as ${account.label}`}</span>${
            account.about ? html`<span class="about">${account.about}</span>` : ''
          }</span
        >
        <span class="what">${host}</span>
        <span class="acts">
          <button id="cancel" type="button" class="pill quiet">Cancel</button>
          <button id="save" type="button" class="pill primary">Save sign-in</button>
        </span>
      </header>
      <div id="note" class="live">Sign in below, then press Save sign-in.</div>
      <div class="bar live">
        <button id="back" type="button" aria-label="Back">
          ${icon_('chevron-left', { size: 16 })}
        </button>
        <button id="reload" type="button" aria-label="Reload">
          ${icon_('refresh-cw', { size: 14 })}
        </button>
        <span id="addr"></span>
      </div>
      <div id="stage" class="live">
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
};
