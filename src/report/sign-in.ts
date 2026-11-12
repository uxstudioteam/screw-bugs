import { brandLink, favicon, html, icon as icon_, Markup, webFonts } from './markup.js';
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
    $('intro').dataset.ended = text;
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

  // The explainer comes first; the browser shows (and its frames start) once the person starts.
  $('start').addEventListener('click', async () => {
    // Reading this takes no requests, so the sign-in may have ended meanwhile.
    try {
      const r = await fetch(base + '/status', { cache: 'no-store' });
      if (!r.ok) return end(GONE);
    } catch {
      return end(GONE);
    }
    document.body.classList.remove('intro');
    resize();
    frames();
  });
  $('decline').addEventListener('click', () => $('cancel').click());
})();`;

/**
 * The live view's Content-Security-Policy: its own script, frames and icons as data URLs, its own
 * routes, and Google Fonts as the reports load them (`webFonts`).
 */
export const SIGN_IN_CSP =
  "default-src 'none'; img-src data:; font-src https://fonts.gstatic.com; " +
  "style-src 'unsafe-inline' https://fonts.googleapis.com; " +
  `script-src ${cspHash(SIGN_IN_SCRIPT)}; connect-src 'self'; base-uri 'none'; ` +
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
.app-icon { display: grid; place-items: center; flex: none; overflow: hidden; border-radius: 14px; background: var(--subtle); color: var(--muted); font: var(--t-lead); text-transform: uppercase; }
.app-icon img { width: 100%; height: 100%; object-fit: contain; }

/* The explainer: what is about to happen, before any browser shows. */
#intro { display: none; }
.intro #intro { display: flex; flex: 1; flex-direction: column; align-items: center; overflow: auto; padding: 56px 16px 48px; text-align: center; }
.intro .live { display: none !important; }
#intro .app { display: flex; align-items: center; gap: 14px; max-width: 100%; text-align: left; }
#intro .app-icon { width: 52px; height: 52px; box-shadow: inset 0 0 0 1px var(--border); }
#intro .app-icon img { padding: 8px; }
#intro .app-name { min-width: 0; }
#intro h1 { margin: 0; font: var(--t-title); letter-spacing: var(--ls-title); overflow-wrap: anywhere; }
#intro .origin { margin: 2px 0 0; font: var(--t-mono); color: var(--muted); overflow-wrap: anywhere; }
#intro .ask { margin: 24px 0 0; max-width: 440px; font: var(--t-body-lg); color: var(--muted); }
#intro .ask strong { display: inline-block; max-width: 100%; color: var(--text); overflow-wrap: anywhere; }
#intro .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 28px; }
#intro .actions .pill { height: 40px; padding: 0 20px; font: var(--t-body); font-weight: 500; }
#intro .fine { margin: 32px 0 0; max-width: 440px; font: var(--t-small); color: var(--muted); }
#intro .fine code { font: var(--t-mono); overflow-wrap: anywhere; }
.intro.over #intro .actions { display: none; }
.intro.over #intro::after { content: attr(data-ended); order: 1; max-width: 440px; margin-top: 24px; font: var(--t-body); color: var(--text); }
#intro .fine { order: 2; }
body:not(.intro) .intro-only { display: none; }

/* The live view: the browser, its controls and Save. */
.live.top .who { display: inline-flex; align-items: center; gap: 10px; min-width: 0; justify-self: start; font: var(--t-body); color: var(--text); }
.live.top .who .app-icon { width: 24px; height: 24px; border-radius: 6px; font: var(--t-small-strong); }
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
@media (max-width: 640px) {
  .top { padding: 0 16px; }
  .top .what, .live.top .who .about { display: none; }
  .live.top { grid-template-columns: 1fr auto; }
  .bar { margin: 0 16px 10px; }
  #note { padding: 0 16px 8px; }
}
`;

/** Exactly the script its hash allows: no whitespace around it. */
const scriptTag = new Markup(`<script>${SIGN_IN_SCRIPT}</script>`);

/**
 * The app's name from its page title: the part before a separator such as `:`, `|`, `·` or ` - `
 * (titles often go on to say what the page is), or the whole title when that part is too short.
 */
export const appName = (title: string): string => {
  const first = title.split(/:\s|\s[|·•–—-]\s/)[0]?.trim() ?? '';
  return first.length >= 3 ? first : title;
};

/** The app's icon, or the first letter of its host where it has none. */
const appIcon = (icon: string | undefined, host: string) =>
  icon
    ? html`<span class="app-icon"><img src="${icon}" alt="" /></span>`
    : html`<span class="app-icon" aria-hidden="true">${host.charAt(0)}</span>`;

/**
 * The live view for signing in to the account `label`, which `about` describes, at the app that
 * `site` names (its title and icon as the sign-in browser read them; its host alone without).
 * First a short explainer (what happens and what is kept), then the browser.
 */
export const renderSignInPage = (account: {
  readonly label: string;
  readonly about: string | undefined;
  readonly origin: string;
  /** Whether the session file is private to the user (not on Windows, where modes do not apply). */
  readonly privateFile: boolean;
  readonly site?: { readonly title: string | undefined; readonly icon: string | undefined };
}): string => {
  const title = account.site?.title;
  // Only an image data URL: anything else is never put in the page.
  const icon = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/.test(account.site?.icon ?? '')
    ? account.site?.icon
    : undefined;
  const host = URL.parse(account.origin)?.host ?? account.origin;
  const name = title === undefined ? host : appName(title);
  const file = `.screw-bugs/accounts/${account.label}.json`;
  return `<!doctype html>\n${html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="referrer" content="no-referrer" />
      <meta http-equiv="Content-Security-Policy" content="${SIGN_IN_CSP}" />
      <title>${`Sign in to ${name} as ${account.label} · screw-bugs`}</title>
      ${icon ? html`<link rel="icon" href="${icon}" />` : favicon} ${webFonts}
      <style>
        ${new Markup(styles + signInStyles)}
      </style>
    </head>
    <body class="intro">
      <header class="top intro-only">
        ${brandLink}
        <span class="what">test account sign-in</span>
        <span></span>
      </header>
      <main id="intro" data-ended="Nothing was saved. You can close this tab.">
        <div class="app">
          ${appIcon(icon, host)}
          <div class="app-name">
            <h1 title="${title ?? host}">${name}</h1>
            <p class="origin">${account.origin}</p>
          </div>
        </div>
        <p class="ask">
          Your coding agent wants to test this app signed in as
          <strong>${account.label}</strong>${account.about ? ` (${account.about})` : ''}. Sign in
          once on the next screen and save it; its tests run signed in after that.
        </p>
        <div class="actions">
          <button id="start" type="button" class="pill primary">Start sign-in</button>
          <button id="decline" type="button" class="pill quiet">Not now</button>
        </div>
        <p class="fine">
          Only this app's cookies and storage are kept, in <code>${file}</code>${
            account.privateFile
              ? ', readable only by you'
              : ' (on Windows, screw-bugs cannot make the file private to you)'
          }.
          Nothing you type is recorded. Passkeys don't work here.
        </p>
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
