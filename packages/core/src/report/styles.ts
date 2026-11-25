import { menuBarStyles } from './menu-bar.js';
import { CROP_WIDE } from './view.js';

/*
 * The styles both pages share: the report and the walkthrough. Colors are tokens with a light and
 * a dark set (greys are Radix Olive, the accent is screw-bugs' lime), plus shadcn/ui's `--input`
 * (a switch's track when off) and `--ring` (the focus ring) mapped onto them: the system's choice by
 * default (`prefers-color-scheme`), or the reader's from the theme button (`data-theme` on the
 * root, set by the page's script). Lime is only ever a fill behind dark text. Recordings,
 * screenshots and the marks drawn over them keep their colors in both themes.
 *
 * Fonts: Geist and Geist Mono, loaded from Google Fonts by each page's head (`webFonts` in
 * markup.ts). Offline, the system's fonts after them in `--sans` and `--mono` take their place,
 * and no weight or slant is ever faked (`font-synthesis: none`).
 */

export const light = `
  --bg: #ffffff; --bg-2: #f9f9f9; --panel: #fcfdfc; --subtle: #eff1ef;
  --border: #d7dad7; --border-strong: #b9bcb8;
  --muted: #60655f; --header: #9a9e98; --text: #1d211c;
  --accent: #94f20d; --on-accent: #1d211c; --accent-subtle: #eef6d6; --accent-border: #abc978;
  --fail: #e54d2e; --fail-text: #d13415; --pass: #8d8d8d;
  --link: #1d211c;
  --input: var(--border-strong); --ring: var(--header);
  --shadow: 0 16px 40px -4px rgba(29, 33, 28, .14), 0 2px 6px rgba(29, 33, 28, .08);
  --scrim: rgba(29, 33, 28, .55);
  --load-dim: rgba(29, 33, 28, .22);
  --caption: #d7dad7; --caption-border: #b9bcb8; --video-edge: #111210;
  --card: #f7f7f7; --chip: #f0f0f0; --divider: #e4e4e4; --ink: #303030; --body-muted: #636363;
  --more-bg: #f4f4f4; --more-border: #d0d0d0; --fail-subtle: #ffebeb; --segment: #c7c8c7;
  --shadow-window: 0 8px 30px rgba(0, 0, 0, .11); --shadow-thumb: 0 2px 6px rgba(0, 0, 0, .15);
  color-scheme: light;
`;

export const dark = `
  --bg: #111210; --bg-2: #181917; --panel: #181917; --subtle: #212220;
  --border: #383a36; --border-strong: #5c625b;
  --muted: #afb5ad; --header: #5c625b; --text: #eceeec;
  --accent: #94f20d; --on-accent: #1d211c; --accent-subtle: #1f2917; --accent-border: #496231;
  --fail: #e54d2e; --fail-text: #ff977d; --pass: #8d8d8d;
  --link: #eceeec;
  --input: var(--border-strong); --ring: var(--muted);
  --shadow: 0 20px 48px -4px rgba(0, 0, 0, .6), 0 2px 6px rgba(0, 0, 0, .4);
  --scrim: rgba(0, 0, 0, .7);
  --load-dim: rgba(0, 0, 0, .5);
  --caption: #181917; --caption-border: #383a36; --video-edge: #383a36;
  --card: #1a1a1a; --chip: #222222; --divider: #2a2a2a; --ink: #eceeec; --body-muted: #b4b4b4;
  --more-bg: #222222; --more-border: #484848; --fail-subtle: #3b1219; --segment: #454843;
  --shadow-window: 0 8px 30px rgba(0, 0, 0, .5); --shadow-thumb: 0 2px 6px rgba(0, 0, 0, .4);
  color-scheme: dark;
`;

export const styles = /* css */ `:root { ${light}
  --video: #111210;
  --mark-red: #e5484d; --mark-green: #12a150; --mark-step: #2f6fd6;
  --sans: "Geist", ui-sans-serif, system-ui, sans-serif;
  --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  /* The type scale (the design's typography spec), as \`font\` values: Geist for everything but
     times, counts, URL-like labels and metadata, which are Geist Mono. Medium is 500, never 600;
     700 only for the title, the section headings and the verdict, the only three with
     letter-spacing (\`--ls-title\`, \`--ls-section\`, \`--ls-lead\`). Nothing is uppercase. */
  --t-title: 700 32px/40px var(--sans); --ls-title: -1px;
  --t-section: 700 24px/30px var(--sans); --ls-section: -0.6px;
  --t-lead: 700 24px/30px var(--sans); --ls-lead: -0.6px;
  --t-body-lg: 400 16px/22px var(--sans);
  --t-prompt: 400 16px/22px var(--sans);
  --t-heading-sm: 500 16px/22px var(--sans);
  --t-card-title: 500 16px/20px var(--sans);
  --t-body: 400 16px/22px var(--sans);
  --t-body-tight: 400 16px/20px var(--sans);
  --t-control: 400 12px/16px var(--sans);
  --t-small: 400 12px/16px var(--sans);
  --t-small-strong: 500 12px/16px var(--sans);
  --t-mono: 400 12px/16px var(--mono);
  --t-mono-strong: 500 12px/16px var(--mono);
  --bar: 56px;
  /* shadcn/ui's states, in this palette: the soft 3 px focus ring (its ring color at half), and
     the hover fill of a subtle control. */
  --ring-soft: color-mix(in srgb, var(--ring) 50%, transparent);
  --focus: 0 0 0 3px var(--ring-soft);
  --subtle-hover: color-mix(in srgb, var(--subtle), var(--border) 60%);
  --ease: .15s ease;
  /* A strong ease-out, for what enters or leaves: it moves at once, then settles. */
  --ease-out: cubic-bezier(.23, 1, .32, 1);
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${dark} } }
:root[data-theme="dark"] { ${dark} }
* { box-sizing: border-box; }
html { background: var(--bg); scroll-padding-top: var(--bar); }
body { margin: 0; color: var(--text); font: var(--t-body); font-synthesis: none; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
a { color: var(--link); text-underline-offset: 2px; }
:focus-visible { outline: 2px solid transparent; outline-offset: 2px; border-radius: 4px; box-shadow: var(--focus); }
button { font: inherit; color: inherit; }
/* Controls change color and ring smoothly, as shadcn/ui's do; a disabled one fades and takes no
   clicks. */
button, summary, a, label.toggle input, .knob { transition: color var(--ease), background-color var(--ease), border-color var(--ease), box-shadow var(--ease), opacity var(--ease); }
button:disabled { opacity: .5; pointer-events: none; }
strong, b { font-weight: 500; }
/* Code in running text is the mono face at the scale's small size, never a size of its own. */
code { font: 400 12px/1.5 var(--mono); }
q.value { quotes: "\\201C" "\\201D"; }
[hidden] { display: none !important; }
.note { color: var(--muted); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.label { margin: 0 0 10px; font: var(--t-small-strong); color: var(--muted); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
h1, h2, h3, h4 { text-wrap: balance; }

/* The menu bar (\`menu-bar.ts\`). It stays on top while the page scrolls, \`--bar\` high (as it is):
   whatever else sticks goes under it. */
${menuBarStyles}
/* The bug of the page's theme, and brand logos (logos.ts), in their own colors. */
.bug { display: block; flex: none; width: 24px; height: 24px; }
.bug img { display: block; width: 100%; height: 100%; image-rendering: pixelated; }
.logo { display: block; flex: none; }
.bug-dark, .gh-dark { display: none; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) :is(.bug-light, .gh-light) { display: none; } :root:not([data-theme="light"]) :is(.bug-dark, .gh-dark) { display: block; } }
:root[data-theme="dark"] :is(.bug-light, .gh-light) { display: none; }
:root[data-theme="dark"] :is(.bug-dark, .gh-dark) { display: block; }

/* What was asked, in quotes, clamped; "read full prompt" opens it in place. */
.prompt { margin: 0 auto; max-width: 46em; text-align: center; font: var(--t-prompt); color: var(--muted); }
.prompt-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
.prompt.open .prompt-text { display: block; -webkit-line-clamp: none; line-clamp: none; }
.prompt-more { margin-top: 2px; font: var(--t-small); color: var(--muted); background: none; border: 0; border-radius: 4px; padding: 4px 2px; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
.prompt-more:hover { color: var(--text); }

/* Status icons: a filled circle with a glyph; never color alone (a label always goes with it). */
.st { display: inline-grid; place-items: center; width: 22px; height: 22px; flex: none; border-radius: 50%; background: var(--sc); color: #fff; }
.st svg { width: 14px; height: 14px; }
.s-passed { --sc: var(--pass); --st: var(--muted); }
.s-failed, .s-blocked, .s-not_verified { --sc: var(--fail); --st: var(--fail-text); }
.s-not_verified .st { background: transparent; color: var(--fail); box-shadow: inset 0 0 0 2px var(--fail); }
.tag { display: inline-flex; align-items: center; gap: 6px; }
.st-label { font: var(--t-small-strong); color: var(--st); white-space: nowrap; }
/* Lucide icons (icons.ts), sized where they are used. */
.icon { flex: none; display: block; }

figure { margin: 0; }

/* The player: a simplified browser window (desktop) or phone (mobile), never covered by controls. */
.window { position: relative; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; background: var(--subtle); box-shadow: var(--shadow); }
.toolbar { position: relative; z-index: 7; display: flex; align-items: center; height: 40px; padding: 0 14px; background: var(--subtle); border-bottom: 1px solid var(--border); }
.dots { display: flex; gap: 8px; }
.dots i { width: 12px; height: 12px; border-radius: 50%; background: #ff5f57; }
.dots i:nth-child(2) { background: #febc2e; }
.dots i:nth-child(3) { background: #28c840; }
.url { position: absolute; left: 50%; transform: translateX(-50%); width: min(380px, 60%); height: 26px; display: flex; align-items: center; justify-content: center; gap: 6px; padding: 0 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel); font: var(--t-small); color: var(--muted); white-space: nowrap; overflow: hidden; }
.url span { overflow: hidden; text-overflow: ellipsis; }
.url:empty::before, .url span:empty::before { content: "\\00a0"; }
.screen { position: relative; aspect-ratio: var(--ar, 16 / 10); background: var(--video); }
.screen video { display: block; width: 100%; height: 100%; object-fit: contain; background: var(--video); cursor: pointer; }
.device-mobile .window { border-radius: 28px; padding: 8px 8px 10px; background: var(--subtle); }
.device-mobile .toolbar { height: 38px; border: 0; padding: 0; margin-bottom: 8px; }
.device-mobile .dots { display: none; }
.device-mobile .url { width: 100%; height: 30px; }
.device-mobile .screen { border-radius: 20px; overflow: hidden; }
/* What the window adds around its screen, in height and in width (toolbar, padding and borders,
   from the rules above): a page that fits the window into a space works out its size from these. */
:root { --win-h: 43px; --win-w: 2px; }
.device-mobile { --win-h: 66px; --win-w: 18px; }
.screen:fullscreen { aspect-ratio: auto; border-radius: 0; }
.unloaded-video { margin: 0; padding: 28px 20px; background: var(--panel); text-align: center; overflow-wrap: anywhere; font: var(--t-body); }
.player.broken .screen { display: none; }
/* Under the note for a video that does not load: a button that copies a prompt for the reader's
   coding agent, what it did, and the prompt in a box when the browser would not copy it. */
.fix-video { display: flex; flex-direction: column; align-items: center; gap: 8px; margin-top: 16px; }
.fix-copy { padding: 8px 16px; border: 1px solid var(--border-strong); border-radius: 999px; background: var(--bg-2); cursor: pointer; }
.fix-copy:hover { background: var(--panel); }
.fix-done:empty { display: none; }
.fix-done { color: var(--muted); }
.fix-text:not([hidden]) { display: block; width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--bg-2); color: inherit; font: 400 12px/18px var(--mono); text-align: left; resize: vertical; }
/* The big play button over a video that has not played yet: the whole screen is its target, the
   circle in the middle shows it. It is over the video, so its colors are the same in both themes. */
.big-play { position: absolute; inset: 0; z-index: 6; display: grid; place-items: center; padding: 0; border: 0; border-radius: inherit; background: rgba(0, 0, 0, .18); color: #fff; cursor: pointer; }
.big-play span { display: grid; place-items: center; width: clamp(48px, 22%, 88px); aspect-ratio: 1; border-radius: 50%; background: rgba(0, 0, 0, .62); box-shadow: 0 0 0 2px rgba(255, 255, 255, .85), 0 6px 24px rgba(0, 0, 0, .35); transition: transform .15s ease, background-color .15s ease; }
.big-play svg { width: 42%; height: 42%; margin-left: 8%; }
.big-play:hover span { background: rgba(0, 0, 0, .78); transform: scale(1.06); }
.big-play:focus-visible { box-shadow: none; }
.big-play:focus-visible span { box-shadow: 0 0 0 2px rgba(255, 255, 255, .85), var(--focus); }
/* While a page loads (\`pageLoads\`), a pill grows out of the window's URL field over the top of the
   video: "Navigating to a new page…" and the address beside a lime hourglass that turns, while the
   video under it is blurred and dimmed. Only clip-path, opacity and transform move. The pill is
   laid out at its full size from the start and clipped to the field's box (\`--from\`, measured by
   the script); one gesture in about 280 ms: the field's address goes, the pill's clip opens
   as it fades in over the field, and its hourglass, then its text, arrive while it opens; all
   ease-out, as the pill enters and leaves, so it moves from the first frame. Leaving is shorter
   and all at once: the content goes, the clip closes back onto the field, and while it closes
   the pill fades into the field's address. Transitions, not
   keyframes, so a seek in the middle turns it around from where it is. With reduced motion (the
   rule at the end) nothing moves: the hourglass stands still and all of it comes and goes at
   once. Clicks go through to the video. */
.loading { position: absolute; inset: 0; z-index: 5; display: grid; place-items: center; padding: 12px; border-radius: inherit; background: var(--load-dim); -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px); opacity: 0; visibility: hidden; pointer-events: none; container-type: inline-size; transition: opacity .2s var(--ease-out), visibility 0s linear .2s; }
.loading.on { opacity: 1; visibility: visible; transition: opacity .2s var(--ease-out); }
.url span { transition: opacity .16s var(--ease-out) .06s; }
.toolbar.loading-on .url span { opacity: 0; transition: opacity .1s var(--ease-out); }
.url-pill { position: absolute; top: 7px; left: 50%; width: min(440px, 76%); height: 52px; transform: translateX(-50%); opacity: 0; filter: drop-shadow(0 8px 14px rgba(0, 0, 0, .2)) drop-shadow(0 1px 1.5px rgba(0, 0, 0, .12)); pointer-events: none; transition: opacity .12s var(--ease-out) .06s; }
.toolbar.loading-on .url-pill { opacity: 1; transition: opacity .12s var(--ease-out); }
.url-pill-body { display: flex; align-items: center; gap: 12px; height: 100%; padding: 0 24px 0 8px; border-radius: 999px; background: var(--bg); color: var(--text); text-align: left; clip-path: var(--from, inset(0 round 999px)); transition: clip-path .22s var(--ease-out); }
.toolbar.loading-on .url-pill-body { clip-path: inset(0 round 999px); transition: clip-path .28s var(--ease-out); }
.url-pill .loading-icon { width: 36px; height: 36px; opacity: 0; transform: scale(.9); transition: opacity .1s var(--ease-out), transform .1s var(--ease-out); }
.url-pill .loading-text { opacity: 0; transform: translateY(4px); transition: opacity .1s var(--ease-out), transform .1s var(--ease-out); }
.toolbar.loading-on .url-pill .loading-icon { opacity: 1; transform: none; transition: opacity .2s var(--ease-out) .04s, transform .2s var(--ease-out) .04s; }
.toolbar.loading-on .url-pill .loading-text { opacity: 1; transform: none; transition: opacity .2s var(--ease-out) .08s, transform .2s var(--ease-out) .08s; }
.toolbar.loading-on .url-pill .loading-icon svg { animation: hourglass 1.6s cubic-bezier(.65, 0, .35, 1) infinite; }
.toolbar.loading-still .url-pill .loading-icon svg { animation-play-state: paused; }
.url-pill .loading-text strong { font: var(--t-card-title); }
.device-mobile .url-pill { top: 4px; width: 100%; height: 46px; }
/* In a window too narrow for the pill beside the window's dots (its 76% reaches them below about
   584 px), the dots step back while it is open. */
.toolbar { container-type: inline-size; }
.dots { transition: opacity .12s var(--ease-out) .06s; }
@container (max-width: 583px) {
  .toolbar.loading-on .dots { opacity: 0; transition: opacity .1s var(--ease-out); }
}
@container (max-width: 420px) {
  .url-pill .loading-text strong { font: var(--t-small-strong); }
}
/* The screen's card: what screen readers get while a page loads, and what shows in the report's
   fullscreen, which has the screen alone, without the URL field, in the middle of it. */
.loading-card { display: flex; align-items: center; gap: 14px; min-width: 0; max-width: min(460px, 100%); padding: 10px 28px 10px 10px; border-radius: 999px; background: var(--bg); color: var(--text); box-shadow: 0 10px 32px rgba(0, 0, 0, .2), 0 1px 3px rgba(0, 0, 0, .12); transform: translateY(4px) scale(.98); transition: transform .2s var(--ease-out); }
.screen:not(:fullscreen) .loading-card { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.loading.on .loading-card { transform: none; }
/* Until the video first plays, its big play button is in the middle: the card goes under it. */
.screen:has(> .big-play) .loading { place-items: end center; padding-bottom: max(12px, 8%); }
.loading-icon { flex: none; display: grid; place-items: center; width: 48px; height: 48px; border-radius: 50%; background: var(--accent); color: var(--on-accent); }
.loading.on .loading-icon svg { animation: hourglass 1.6s cubic-bezier(.65, 0, .35, 1) infinite; }
.loading.still .loading-icon svg { animation-play-state: paused; }
@keyframes hourglass { 0%, 55% { transform: rotate(0deg); } 100% { transform: rotate(180deg); } }
.loading-text { display: grid; gap: 2px; min-width: 0; }
.loading-text strong { font: var(--t-heading-sm); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.loading-url { font: var(--t-mono); color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.loading-url:empty { display: none; }
@container (max-width: 420px) {
  .loading-card { gap: 10px; padding: 6px 18px 6px 6px; }
  .loading-card .loading-icon { width: 34px; height: 34px; }
  .loading-card .loading-icon svg { width: 16px; height: 16px; }
  .loading-card .loading-text strong { font: var(--t-small-strong); }
}
.novideo { margin: 0; padding: 18px 20px; border: 1px dashed var(--border-strong); border-radius: 12px; background: var(--bg-2); color: var(--muted); }

/* Controls: time · scrubber · length; then play, speed, a toggle and fullscreen. */
.controls { display: grid; gap: 10px; margin: 14px auto 0; }
.line1 { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 12px; font: var(--t-mono); color: var(--text); }
.line1 .total { color: var(--muted); text-align: right; }
.scrub { position: relative; height: 28px; cursor: pointer; touch-action: none; }
.scrub:focus-visible { border-radius: 8px; }
.track { position: absolute; inset: 11px 0; border-radius: 3px; background: var(--subtle); }
.done { position: absolute; left: 0; top: 0; bottom: 0; width: 0; border-radius: 3px; background: var(--text); }
.idle { position: absolute; top: 0; bottom: 0; border-radius: 3px; background: var(--border-strong); }
.seg { position: absolute; top: -1px; bottom: -1px; border-radius: 3px; background: var(--segment); }
.seg.s-failed, .seg.s-blocked, .seg.s-not_verified { background: var(--fail); }
.seg.off { opacity: .35; }
.seg.on { outline: 2px solid var(--accent); outline-offset: 2px; }
.head { position: absolute; top: 4px; width: 4px; height: 20px; margin-left: -2px; border-radius: 2px; background: var(--text); box-shadow: 0 0 0 2px var(--bg); pointer-events: none; }
.line2 { display: flex; justify-content: center; align-items: center; gap: 14px; flex-wrap: wrap; }
/* Buttons, toggle groups and switches with shadcn/ui's states (hover, focus ring, pressed),
   in the design's shapes and colors. */
.play { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; border: 0; background: var(--text); color: var(--bg); cursor: pointer; }
.play:hover { background: color-mix(in srgb, var(--text) 88%, var(--bg)); }
.play svg { width: 15px; height: 15px; }
.play .i-pause, .play.playing .i-play { display: none; }
.play.playing .i-pause { display: block; }
.speed { display: inline-flex; padding: 3px; border-radius: 999px; background: var(--subtle); }
.speed button { min-width: 40px; height: 30px; border: 0; border-radius: 999px; background: none; color: var(--muted); font: var(--t-control); cursor: pointer; }
.speed button:hover { color: var(--text); background: var(--subtle-hover); }
.speed button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); font-weight: 500; }
.toggle { display: inline-flex; align-items: center; gap: 8px; border: 0; background: none; padding: 4px 2px; font: var(--t-control); color: var(--text); cursor: pointer; }
/* A switch: its track is the focus ring's place, not the whole button with its words. */
.toggle .knob, label.toggle input { position: relative; width: 34px; height: 20px; flex: none; border-radius: 999px; background: var(--input); }
.toggle:focus-visible { box-shadow: none; }
.toggle:focus-visible .knob, label.toggle input:focus-visible { box-shadow: var(--focus); }
.toggle .knob::after, label.toggle input::after { content: ""; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: var(--bg); transition: left .15s; }
.toggle[aria-pressed="true"] .knob, label.toggle input:checked { background: var(--accent); }
.toggle[aria-pressed="true"] .knob::after, label.toggle input:checked::after { left: 17px; background: var(--on-accent); }
label.toggle input { appearance: none; margin: 0; cursor: pointer; }
.full { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; border: 0; background: var(--subtle); color: var(--text); cursor: pointer; }
.full:hover { background: var(--subtle-hover); }
.full .i-out, .full.out .i-full { display: none; }
.full.out .i-out { display: block; }
.chip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 999px; background: var(--subtle); font: var(--t-mono); color: var(--muted); white-space: nowrap; }

/* Screenshots: a frame per image, the agent's marks and step boxes drawn over it by code. */
.frame { position: relative; display: grid; overflow: hidden; text-decoration: none; container-type: inline-size; background: var(--bg-2); }
/* A frame that opens the viewer is a button, so a screenshot never opens in a tab. */
button.frame { width: 100%; margin: 0; padding: 0; border: 0; border-radius: 0; font: inherit; color: inherit; text-align: inherit; cursor: zoom-in; }
.frame img { display: block; width: 100%; height: auto; }
.frame.zoom img { position: absolute; max-width: none; height: auto; }
.frame > img, .frame > .unloaded { grid-area: 1 / 1; }
.frame > img { color: transparent; }
.frame > .unloaded { align-self: start; justify-self: center; max-width: 34em; padding: 10px 12px; font: var(--t-small); text-align: center; color: var(--muted); overflow-wrap: anywhere; }
.unloaded code { font: var(--t-mono); }
.broken .frame > img, .broken .mk { display: none; }
.broken .frame > .unloaded { align-self: center; color: var(--text); }
.shot, .crop { container: fig / inline-size; }

/* Marks go over their element and draw outside it: a line \`--gap\` away from its edges, with a
   white ring on either side and a dark one outside, so they read on any page and never cover what
   they mark. Lines and labels shrink with the frame (container units), down to a readable least;
   the report's code works out the same sizes to place labels (see \`reach\`, \`labelSize\`). Only on
   an edge of the image (\`.fl-*\`), with no room outside, does the line go inside. */
.mk { --bw: clamp(1.5px, 0.4cqi, 3px); --gap: clamp(1px, 0.25cqi, 2px); --in: calc(-1 * (var(--gap) + var(--bw))); --t: var(--in); --r: var(--in); --b: var(--in); --l: var(--in); --out: calc(var(--gap) + var(--bw) + 2px); --ot: var(--out); --or: var(--out); --ob: var(--out); --ol: var(--out); position: absolute; pointer-events: none; }
.mk::before { content: ""; position: absolute; inset: var(--t) var(--r) var(--b) var(--l); border: var(--bw) solid var(--mk-c); border-radius: 3px; box-shadow: 0 0 0 1px rgba(255,255,255,.95), 0 0 0 2px rgba(0,0,0,.35), inset 0 0 0 1px rgba(255,255,255,.95); }
.mk.fl-t { --t: 0px; } .mk.fl-r { --r: 0px; } .mk.fl-b { --b: 0px; } .mk.fl-l { --l: 0px; }
.mk:is(.fl-t, .cut-t) { --ot: 0px; } .mk:is(.fl-r, .cut-r) { --or: 0px; }
.mk:is(.fl-b, .cut-b) { --ob: 0px; } .mk:is(.fl-l, .cut-l) { --ol: 0px; }
.mk-red { --mk-c: var(--mark-red); }
.mk-green { --mk-c: var(--mark-green); }
.mk-step { --mk-c: var(--mark-step); --bw: clamp(1px, 0.3cqi, 2px); }
.mk-step::before { border-style: dashed; }
/* The whole element around a mark that covers only a part of it (the agent's region). */
.mk-el { position: absolute; pointer-events: none; border: 1.5px dashed var(--mk-c); border-radius: 3px; box-shadow: 0 0 0 1px rgba(255,255,255,.7); }
.broken .mk-el, .mk-toggle:not(:checked) ~ .frame .mk-el { display: none; }
.mk-n { position: absolute; padding: 1px 0.5em; border-radius: 3px; font: 700 12px/1.4 var(--sans); color: #fff; white-space: nowrap; background: var(--mk-c); box-shadow: 0 0 0 1.5px rgba(255,255,255,.95); }
/* The agent's marks are labelled bold, as on their annotated copies; a step's own box, medium. */
.mk-step .mk-n { font-weight: 500; }
/* Labels sit outside their box, on the side code picked (see placeLabels), never over the element. */
.at-above-start, .at-above-end { bottom: calc(100% + var(--ot) + 4px); }
.at-below-start, .at-below-end { top: calc(100% + var(--ob) + 4px); }
.at-above-start, .at-below-start { left: calc(-1 * var(--ol)); }
.at-above-end, .at-below-end { right: calc(-1 * var(--or)); }
.at-right { left: calc(100% + var(--or) + 4px); top: calc(-1 * var(--ot)); }
.at-left { right: calc(100% + var(--ol) + 4px); top: calc(-1 * var(--ot)); }
.at-inside { left: 0; top: 0; }
.mk-toggle { position: absolute; opacity: 0; pointer-events: none; }
.mk-toggle:not(:checked) ~ .frame .mk { display: none; }
.mk-switch { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font: var(--t-small-strong); color: var(--muted); border-radius: 999px; padding: 3px 10px 3px 8px; background: var(--subtle); transition: background-color var(--ease), box-shadow var(--ease); }
.mk-switch:hover { background: var(--subtle-hover); color: var(--text); }
.mk-toggle:checked ~ * .mk-switch .i-off, .mk-toggle:not(:checked) ~ * .mk-switch .i-on { display: none; }
.mk-toggle:focus-visible ~ * .mk-switch { box-shadow: var(--focus); }
.lg-red, .lg-green, .lg-step { display: inline-flex; align-items: baseline; gap: 7px; }
.key { display: inline-grid; place-items: center; min-width: 20px; height: 18px; padding: 0 4px; border: 3px solid; border-radius: 3px; font: 700 12px/1 var(--sans); color: #fff; align-self: center; }
.lg-red .key { border-color: var(--mark-red); background: var(--mark-red); }
.lg-green .key { border-color: var(--mark-green); background: var(--mark-green); }
.lg-step .key { border: 2px dashed var(--mark-step); background: transparent; }
.mk-legend { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 4px; font: var(--t-control); }
.mk-legend li { display: flex; gap: 8px; align-items: baseline; overflow-wrap: anywhere; }
.mk-legend .unplaced .key { opacity: .45; }
@container fig (width < ${CROP_WIDE.frame}px) { :is(.shot, .crop) .v-wide { display: none; } }
@container fig (width >= ${CROP_WIDE.frame}px) { :is(.shot, .crop) .v-narrow { display: none; } }

@media (min-width: 768px) { :root { --bar: 72px; } }
@media (max-width: 680px) {
  .speed button { min-width: 36px; }
}
@media (max-width: 900px) {
  .line2 { gap: 8px; }
  .toggle .wide { display: none; }
}
@media print {
  html { background: #fff; }
  .mk-switch, .controls { display: none; }
}
@media (prefers-reduced-motion: reduce) { *, *::before, *::after, ::backdrop { scroll-behavior: auto !important; transition: none !important; animation: none !important; } }
`;
