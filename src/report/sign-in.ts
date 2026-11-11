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
#intro { display: none; }
.intro #intro { display: block; flex: 1; overflow: auto; padding: 32px 16px 48px; }
.intro header, .intro #note, .intro .bar, .intro #stage { display: none; }
.intro.over #intro .actions { display: none; }
.intro.over #intro::after { content: attr(data-ended); display: block; max-width: 620px; margin: 16px auto 0; color: var(--muted); }
#intro .card { max-width: 620px; margin: 0 auto; }
#intro .site { display: flex; align-items: center; gap: 12px; margin: 0 0 20px; min-width: 0; }
#intro .site img, #intro .site .mark { flex: none; width: 40px; height: 40px; border-radius: 10px; object-fit: contain; }
#intro .site .mark { display: grid; place-items: center; background: var(--stage); font-size: 18px; font-weight: 650; text-transform: uppercase; }
#intro .site div { display: flex; flex-direction: column; min-width: 0; }
#intro .site strong { font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#intro .site span { color: var(--muted); font-size: 13px; overflow-wrap: anywhere; }
header .favicon { width: 18px; height: 18px; object-fit: contain; }
#intro .eyebrow { margin: 0 0 8px; color: var(--muted); font-size: 13px; letter-spacing: 0.02em; }
#intro h1 { margin: 0 0 12px; font-size: 24px; line-height: 1.25; font-weight: 650; overflow-wrap: anywhere; }
#intro .ask { margin: 0 0 24px; font-size: 16px; }
#intro .ask .about { color: var(--muted); }
#intro ol { margin: 0 0 24px; padding: 0; list-style: none; counter-reset: step; }
#intro li { counter-increment: step; position: relative; padding: 0 0 16px 40px; font-size: 15px; line-height: 1.5; }
#intro li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--stage); font-size: 13px; font-weight: 650; }
#intro .kept { margin: 0 0 24px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px; line-height: 1.5; }
#intro .kept h2 { margin: 0 0 6px; font-size: 14px; font-weight: 650; }
#intro .kept p { margin: 0 0 8px; color: var(--muted); }
#intro .kept p:last-child { margin: 0; }
#intro code { font-family: ui-monospace, monospace; font-size: 12.5px; overflow-wrap: anywhere; }
#intro .actions { display: flex; flex-wrap: wrap; gap: 10px; }
#intro .actions button { padding: 10px 18px; font-size: 15px; }
`;

/** Exactly the script its hash allows: no whitespace around it. */
const scriptTag = new Markup(`<script>${SIGN_IN_SCRIPT}</script>`);

/**
 * The live view for signing in to the account `label`, which `about` describes, at the app that
 * `site` names (its title and icon as the sign-in browser read them; the origin alone without).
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
  return `<!doctype html>\n${html`<html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="referrer" content="no-referrer" />
      <meta http-equiv="Content-Security-Policy" content="${SIGN_IN_CSP}" />
      <title>${`Sign in to ${title ?? host} as ${account.label} · screw-bugs`}</title>
      ${icon ? html`<link rel="icon" href="${icon}" />` : ''}
      <style>
        ${new Markup(signInStyles)}
      </style>
    </head>
    <body class="intro">
      <main id="intro" data-ended="Nothing was saved. You can close this tab.">
        <div class="card">
          <p class="eyebrow">screw-bugs · test account sign-in</p>
          <div class="site">
            ${
              icon
                ? html`<img src="${icon}" alt="" width="40" height="40" />`
                : html`<span class="mark" aria-hidden="true">${host.charAt(0)}</span>`
            }
            <div>
              <strong>${title ?? host}</strong>
              <span>${account.origin}</span>
            </div>
          </div>
          <h1>${`Your coding agent wants to test ${account.origin} signed in`}</h1>
          <p class="ask">
            It asked for the test account <strong>${account.label}</strong>${
              account.about ? html`<span class="about"> (${account.about})</span>` : ''
            }.
            Sign in to it once here, and its tests run signed in from then on.
          </p>
          <ol>
            <li>
              Press <strong>Start</strong>. You'll see ${account.origin} in a browser that
              screw-bugs runs on the computer your agent works on, shown here live. Click, scroll
              and type in it as usual.
            </li>
            <li>
              Sign in as that kind of user. Use a test account rather than your own, if you have
              one.
            </li>
            <li>
              Once you're signed in, press <strong>Save sign-in</strong> at the top. Then tell your
              agent to start its tests again.
            </li>
          </ol>
          <section class="kept">
            <h2>What is kept</h2>
            <p>
              ${
                `Only the cookies and storage ${account.origin} itself gets: not your password, ` +
                'nothing you type, and not the sign-in pages of other sites (such as GitHub).'
              }
            </p>
            <p>
              They stay on that computer, in
              <code>${`.screw-bugs/accounts/${account.label}.json`}</code> in the project,
              ${
                account.privateFile
                  ? 'readable only by you.'
                  : 'with the access settings of that folder (on Windows, screw-bugs cannot make the file private to you).'
              }
              Remove them any time with
              <code>${`npx screw-bugs accounts remove ${account.label}`}</code>.
            </p>
            <p>Passkeys and security keys don't work here; sign in with a password and a code.</p>
          </section>
          <div class="actions">
            <button id="start" type="button" class="primary">Start</button>
            <button id="decline" type="button">Not now</button>
          </div>
        </div>
      </main>
      <header>
        ${icon ? html`<img class="favicon" src="${icon}" alt="" width="18" height="18" />` : ''}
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
};
