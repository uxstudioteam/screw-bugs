import { menuBarStyles } from './menu-bar.js';
import { overlayStyles } from './overlay.js';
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
  --caption: #d7dad7; --caption-border: #b9bcb8; --video-edge: #111210;
  --card: #f7f7f7; --chip: #f0f0f0; --divider: #e4e4e4; --ink: #303030; --body-muted: #636363;
  --more-bg: #f4f4f4; --more-border: #d0d0d0; --fail-subtle: #ffebeb; --warn: #ab6400; --segment: #c7c8c7;
  --shadow-window: 0 8px 30px rgba(0, 0, 0, .11); --shadow-thumb: 0 2px 6px rgba(0, 0, 0, .15);
  --ok: #99d52a; --ok-mark: #ffffff; --bad: #e54d2e; --bad-mark: #ffffff; --trig-border: #bababa;
  --float-bg: #ffffff; --float-border: #1d211c1a; --float-shadow: 0 8px 24px #1d211c26;
  --pill-bg: #fcfcfc; --pill-border: #d4d4d4;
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
  --caption: #181917; --caption-border: #383a36; --video-edge: #383a36;
  --card: #1a1a1a; --chip: #222222; --divider: #2a2a2a; --ink: #eceeec; --body-muted: #b4b4b4;
  --more-bg: #222222; --more-border: #484848; --fail-subtle: #3b1219; --warn: #ffc53d; --segment: #454843;
  --shadow-window: 0 8px 30px rgba(0, 0, 0, .5); --shadow-thumb: 0 2px 6px rgba(0, 0, 0, .4);
  --ok: #99d52a; --ok-mark: #141807; --bad: #e5484d; --bad-mark: #1c1312; --trig-border: #383a36;
  --float-bg: #1a1a1a; --float-border: #ffffff1a; --float-shadow: 0 8px 24px #00000080;
  --pill-bg: #111210; --pill-border: #383a36;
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
.toolbar { position: relative; display: flex; align-items: center; height: 40px; padding: 0 14px; background: var(--subtle); border-bottom: 1px solid var(--border); }
.dots { display: flex; gap: 8px; }
.dots i { width: 12px; height: 12px; border-radius: 50%; background: #ff5f57; }
.dots i:nth-child(2) { background: #febc2e; }
.dots i:nth-child(3) { background: #28c840; }
.url { position: absolute; left: 50%; transform: translateX(-50%); width: min(380px, 60%); height: 26px; display: grid; grid-template-columns: minmax(0, auto); align-items: center; justify-content: center; padding: 0 10px; border: 1px solid var(--border); border-radius: 999px; background: var(--panel); font: var(--t-small); color: var(--muted); white-space: nowrap; overflow: hidden; }
.url span { overflow: hidden; text-overflow: ellipsis; }
.url:empty::before, .url span:empty::before { content: "\\00a0"; }
/* While a reload plays, the address crossfades to "Reloading page": the address leaves first,
   rising out, and the label rises in just after it, so the two never stand on each other. Leaving
   is the same the other way round. Transitions, so a seek halfway turns them around from where
   they are. The icon spins while the video plays, and stops where it is when it pauses or the
   label goes. Both stand in the field's one grid cell, so a field as wide as its contents (the
   walkthrough's fullscreen) fits the wider of them. */
.url :is(.addr, .reload) { grid-area: 1 / 1; }
.url .addr { transition: opacity .2s var(--ease-out) .04s, transform .2s var(--ease-out) .04s; }
.url .reload { display: flex; align-items: center; justify-content: center; gap: 6px; color: var(--text); opacity: 0; transform: translateY(4px); pointer-events: none; transition: opacity .12s var(--ease-out), transform .12s var(--ease-out); }
.url.reloading .addr { opacity: 0; transform: translateY(-4px); transition-duration: .12s; transition-delay: 0s; }
.url.reloading .reload { opacity: 1; transform: none; transition-duration: .2s; transition-delay: .04s; }
.url .reload svg { flex: none; animation: url-spin .9s linear infinite paused; }
.url.reloading:not(.still) .reload svg { animation-play-state: running; }
@keyframes url-spin { to { transform: rotate(360deg); } }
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
.novideo { margin: 0; padding: 18px 20px; border: 1px dashed var(--border-strong); border-radius: 12px; background: var(--bg-2); color: var(--muted); }

/* Controls: time · scrubber · length; then play, speed, a toggle and fullscreen. */
.controls { position: relative; display: grid; gap: 10px; margin: 14px auto 0; }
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
.line2 { display: flex; justify-content: center; align-items: center; gap: 12px; flex-wrap: wrap; }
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
.link-box { display: inline-flex; }
.link { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; border: 0; background: var(--subtle); color: var(--text); cursor: pointer; }
.link:hover { background: var(--subtle-hover); }
.link .i-copied, .link.copied .i-link { display: none; }
.link.copied .i-copied { display: block; }
/* What copying the link did, in a bubble centred over the controls (the button can be anywhere
   in a wrapped row); nothing shows while it is empty. */
.link-said { position: absolute; bottom: calc(100% + 8px); left: 50%; transform: translateX(-50%); z-index: 2; padding: 4px 10px; border-radius: 8px; background: var(--text); color: var(--bg); font: var(--t-control); white-space: nowrap; pointer-events: none; }
.link-said:empty { display: none; }
.link-said.warn { width: max-content; max-width: min(320px, 100%); white-space: normal; line-height: 1.35; padding: 8px 12px; }
/* Which link the button copies: the moment shown or the whole video. Over the button (the script
   places it there, kept inside the controls), as the page's other popovers look. */
.link-menu { position: absolute; z-index: 9; display: grid; gap: 2px; width: max-content; max-width: 100%; padding: 6px; border: 1px solid var(--border); border-radius: 12px; background: var(--bg); box-shadow: var(--shadow); }
.link-menu[hidden] { display: none; }
.link-menu button { display: block; min-height: 36px; padding: 8px 12px; border: 0; border-radius: 8px; background: none; color: var(--text); font: var(--t-control); text-align: left; cursor: pointer; }
.link-menu button:hover { background: var(--subtle); }
.link-menu button:focus-visible { background: var(--subtle); outline: none; box-shadow: var(--focus); }
.link-menu .link-at { font-variant-numeric: tabular-nums; }
.chip { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 10px; border-radius: 999px; background: var(--subtle); font: var(--t-mono); color: var(--muted); white-space: nowrap; }
${overlayStyles}

/* Screenshots: a frame per image, the agent's marks and step boxes drawn over it by code. */
.frame { position: relative; display: grid; overflow: hidden; text-decoration: none; container-type: inline-size; background: var(--bg-2); }
/* A frame that opens the viewer is a button, so a screenshot never opens in a tab. */
button.frame { width: 100%; margin: 0; padding: 0; border: 0; border-radius: 0; font: inherit; color: inherit; text-align: inherit; cursor: zoom-in; }
.frame img { display: block; width: 100%; height: auto; }
.frame.zoom img { position: absolute; max-width: none; height: auto; }
.frame > img, .frame > .unloaded { grid-area: 1 / 1; }
.frame > img { color: transparent; }
.js .frame > .unloaded[aria-hidden="true"] { display: none; }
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

/**
 * Fullscreen, in both pages (see below). Each page adds it after its own styles, so that it wins
 * over the page's layout of the player at the same specificity.
 */
export const fullscreenStyles = /* css */ `/* Fullscreen, in both pages, is the whole page (\`.fs\`), not only the video: the top bar, the
   video in a dark card as big as fits below where its stage starts (\`--fs-top\`, set by the
   page's script), its address over it and the step playing now as a caption across its foot
   (\`.fs-cap\`, with the icon of the input it gave, \`.fs-ico\`), then the controls. Each page
   leaves out the rest of itself. On a wide screen it is \`.focus\`: the same layout in the
   browser's window, never its whole screen (see \`PLAYER_JS\`). */
.fs-cap, .fs-ico, .fs-close { display: none; }
/* Fullscreen's close button, at the video's top right corner, on the address's line (which keeps
   clear of it, centred, at most the width less 52 px on either side): back to the
   page as it was (as the controls' exit button and Escape). Over the video, so like the address. */
.fs:is(:fullscreen, .focus) .fs-close { display: grid; place-items: center; position: absolute; top: 6px; right: 12px; z-index: 8; width: 32px; height: 32px; padding: 0; border: 0; border-radius: 50%; background: var(--subtle); color: var(--text); cursor: pointer; }
.fs:is(:fullscreen, .focus) .fs-close:hover { background: var(--subtle-hover); }
.fs:fullscreen { overflow: auto; }
.fs:is(:fullscreen, .focus) { padding-bottom: 0; background: var(--bg); }
.fs:is(:fullscreen, .focus) .fs-main { display: block; padding: 0 24px; }
.fs:is(:fullscreen, .focus) .fs-stage { --fit-gap: 20px; --win-cap: 100cqw; --win-h: 60px; --win-w: 2px; --player-pad: 0px; --player-cap: none; position: static; width: 100%; max-width: none; max-height: calc(100dvh - var(--fs-top, var(--bar)) - var(--fit-gap)); margin: 0; padding: 0; background: none; }
.fs:is(:fullscreen, .focus) .fs-stage::after { display: none; }
.fs:is(:fullscreen, .focus) .fs-stage .player { padding: 0; background: none; }
.fs:is(:fullscreen, .focus) .window { padding: 0 0 58px; border-radius: 12px; border-color: var(--video-edge); background: var(--video); box-shadow: none; }
.fs:is(:fullscreen, .focus) .screen { border-radius: 0; }
.fs:is(:fullscreen, .focus) .toolbar { position: absolute; top: 10px; left: 0; right: 0; z-index: 7; height: auto; margin: 0; padding: 0 12px; justify-content: center; border: 0; background: none; pointer-events: none; }
.fs:is(:fullscreen, .focus) .dots { display: none; }
.fs:is(:fullscreen, .focus) .url { position: static; transform: none; width: auto; max-width: min(420px, 70%, calc(100% - 104px)); height: 24px; padding: 0 14px; border-radius: 999px; background: var(--subtle); }
/* On a player too narrow for both (its toolbar under 134 px inside its padding, the pill's least
   width and 52 px either side; as a tall recording fitted to a short screen can be), the address
   gives way to the close button. */
.fs:is(:fullscreen, .focus) .toolbar { container-type: inline-size; }
@container (width < 134px) { .fs:is(:fullscreen, .focus) .toolbar .url { visibility: hidden; } }
.fs:is(:fullscreen, .focus) .url:has(span:empty) { visibility: hidden; }
.fs:is(:fullscreen, .focus) .fs-cap:not([hidden]) { display: block; position: absolute; left: 50%; bottom: 22px; z-index: 7; transform: translateX(-50%); max-width: min(720px, calc(100% - 32px)); margin: 0; padding: 12px 40px; border: 1px solid var(--caption-border); border-radius: 8px; background: var(--caption); color: var(--text); font: 400 16px/22px var(--sans); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
.fs:is(:fullscreen, .focus) .ov-act { display: none !important; }
.fs:is(:fullscreen, .focus) .fs-cap code { font-size: 12px; }
.fs:is(:fullscreen, .focus) .fs-cap .fs-ico { display: inline-block; margin-right: 10px; vertical-align: -4px; color: var(--muted); }
.fs:is(:fullscreen, .focus) .fs-cap .fs-ico svg { display: block; }
.fs:is(:fullscreen, .focus) .player.broken .fs-cap { display: none; }
.fs:is(:fullscreen, .focus) .fs-stage .controls { width: min(810px, 100%); }
/* On a phone it takes the whole screen, also where the browser lays the page out instead of
   giving it the screen (an iPhone): no top bar, the video with its overlay as big as fits,
   centred, the controls under it. */
@media (max-width: 900px) {
  .fs:is(:fullscreen, .focus) { position: fixed; inset: 0; z-index: 30; display: flex; flex-direction: column; justify-content: center; height: 100dvh; padding: 12px 0 max(12px, env(safe-area-inset-bottom)); overflow: hidden; box-sizing: border-box; }
  .fs:is(:fullscreen, .focus) .menubar { display: none; }
  .fs:is(:fullscreen, .focus) .fs-stage { --fs-top: 0px; --fit-top: 0px; max-height: calc(100dvh - 24px); }
  .fs:is(:fullscreen, .focus) .fs-main { padding: 0 12px; }
  .fs:is(:fullscreen, .focus) .fs-cap:not([hidden]) { bottom: 14px; padding: 8px 16px; font: var(--t-body); }
}
`;
