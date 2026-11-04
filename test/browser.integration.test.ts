import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Clock, Config, Effect, FileSystem, Layer, Option, Path, Schema } from 'effect';
import { type Browser as Chromium, type CDPSession, chromium, devices } from 'playwright-core';
import { BrowserPlaywright, deviceLabel, MOBILE_DEVICE } from '../src/browser-playwright/index.js';
import {
  captureState,
  findText,
  hasContent,
  revealPage,
} from '../src/browser-playwright/capture.js';
import { annotateAll } from '../src/browser-playwright/annotate.js';
import {
  CdpCalled,
  CdpDocument,
  ContentBox,
  FrameInfo,
  ELSEWHERE_TIMEOUT_MS,
  framePoint,
  widgetAtOrigin,
  visualOf,
  NearText,
  newSession,
  REVEAL,
} from '../src/browser-playwright/page.js';
import { checkUploads } from '../src/cli/uploads.js';
import {
  type ActionTrace,
  Browser,
  Engine,
  type PageActionFailed,
  resolveHighlight,
  resolveTarget,
  webmDurationMs,
} from '../src/core/index.js';
import {
  annotatedFile,
  candidateKey,
  type CaseEntry,
  type CaseLedger,
  findingsRevision,
  type JobRecord,
  type Point,
  REASON_MAX,
  reportBundleOf,
  ShotPage,
  type Target,
} from '../src/schema/index.js';
import { renderWalkthrough, ReportRendererHtml } from '../src/report/index.js';
import { AccountBookEmpty, NotifierSilent, storageAt, tempRoot } from './fakes.js';

const pages: Record<string, string> = {
  '/': `<!doctype html><title>Fixture</title>
    <h1>Welcome to the fixture</h1>
    <form action="/dashboard">
      <label for="email">Email</label><input id="email" name="email">
      <button type="submit">Sign in</button>
    </form>`,
  '/dashboard': `<!doctype html><title>Dashboard</title><p>Signed in</p>`,
  // Two frames a highlight's `iframe.f` matches, one of which says it is visible with a string,
  // so it cannot be described; and the same page with only one of them matching.
  '/frames-unread': `<!doctype html><title>Frames</title>
    <iframe class="f" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>
    <iframe class="f" id="odd" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>
    <script>document.getElementById('odd').checkVisibility = function () { return 'yes'; };</script>`,
  '/frames-read': `<!doctype html><title>Frames</title>
    <iframe class="f" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>
    <iframe class="g" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>`,
  // A page that says it is scrolled to Infinity.
  '/scroll-infinite': `<!doctype html><title>Scroll</title><div style="height: 3000px">Tall</div>
    <script>Object.defineProperty(window, 'scrollY', { get: () => Infinity });</script>`,
  // Text in boxes with nothing between them in the markup, inline text that runs on, and text
  // nobody sees.
  '/nav': `<!doctype html><title>Nav</title>
    <style>nav { display: flex; gap: 16px } .pill { display: inline-block; padding: 0 8px }</style>
    <nav><a href="/">Home</a><a href="/pricing">Pricing</a><a href="/blog">Blog</a></nav><span class="pill">New</span><span class="pill">Sign up</span>
    <p>Hel<b>lo</b> there<span hidden>secret</span><span style="visibility:hidden">ghost</span><br>again</p>`,
  // A cookie set in one case, and a page that says whether it is there.
  '/remember': `<!doctype html><title>Remember</title>
    <script>document.cookie = 'who=ada; path=/'</script><p>Remembered</p>`,
  '/who': `<!doctype html><title>Who</title><p id="who"></p>
    <script>document.getElementById('who').textContent = document.cookie.includes('who=ada') ? 'Hello Ada' : 'Hello stranger'</script>`,
  // Links to error pages, and things that must not count as one: a hash link, a missing image
  // and a failing fetch.
  '/links': `<!doctype html><title>Links</title>
    <a href="/missing">Broken</a> <a href="/moved">Moved</a> <a href="/slow-missing">Slow</a>
    <a href="#more">More</a> <a href="/dashboard">Dashboard</a>
    <img src="/missing.png" alt="">
    <form action="/missing"><label>Search <input name="q"></label></form>
    <p id="more">More below</p>
    <script>fetch('/api/missing')</script>`,
  // Ways off the web: links, a script and a redirect to a local file, data and script URLs.
  '/local': `<!doctype html><title>Local</title>
    <a href="file:///etc/hostname">Hostname</a>
    <a href="data:text/html,<p>from data</p>">Data</a>
    <a href="javascript:document.body.textContent='from script'">Script</a>
    <button onclick="location='file:///etc/hostname'">Open file</button>`,
  // A button that schedules a navigation whose document answers only after the click's wait is
  // over, and a link to a page that never answers.
  '/late': `<!doctype html><title>Late</title>
    <button onclick="setTimeout(() => { location = '/late-missing'; }, 100)">Late</button>
    <a href="/hang">Hang</a>`,
  // Links that open new tabs.
  '/tabs': `<!doctype html><title>Tabs</title><p>The tabs page</p>
    <a href="/missing" target="_blank">Broken tab</a>
    <a href="/dashboard" target="_blank">Dashboard tab</a>`,
  // A link that changes where it goes as it is pressed.
  '/swap': `<!doctype html><title>Swap</title>
    <a href="/dashboard" onmousedown="this.href='javascript:document.body.textContent=&quot;from script&quot;'">Script swap</a>
    <a href="/dashboard" onmousedown="this.href='data:text/html,<p>from data</p>'">Data swap</a>`,
  // Frames: one the page points at a data: URL, one at a local file, and harmless ones.
  '/frames': `<!doctype html><title>Frames</title><p>The frames page</p>
    <iframe id="f" src="/dashboard"></iframe>
    <iframe srcdoc="<p>inline</p>"></iframe><iframe></iframe>
    <iframe src="http://127.0.0.1:1/"></iframe>
    <button onclick="document.getElementById('f').src='data:text/html,<p>from data</p>'">Data frame</button>
    <button onclick="document.getElementById('f').src='file:///etc/hostname'">File frame</button>`,
  // A disabled button, while a timer the button has nothing to do with opens a slow tab.
  '/disabled': `<!doctype html><title>Disabled</title>
    <button disabled>Go</button>
    <script>setTimeout(() => window.open('/slow-page'), 500)</script>`,
  // A tab that starts blank and only later goes to a page that answers 404 slowly, while the
  // text the case waits for shows up later still.
  '/popup-late': `<!doctype html><title>Popup late</title>
    <button onclick="const w = window.open('about:blank');
      setTimeout(() => { w.location = '/slow-missing'; }, 800);
      setTimeout(() => { document.body.append('Ready'); }, 1200)">Open</button>`,
  // Tabs that cannot be loaded: a port Chromium refuses, and one nothing listens on.
  '/popup-dead': `<!doctype html><title>Popup dead</title>
    <button onclick="window.open('http://127.0.0.1:1/')">Unsafe port</button>
    <a href="http://127.0.0.1:CLOSED_PORT/" target="_blank">Closed port</a>`,
  '/slow-page': `<!doctype html><title>Slow</title><p>A page that answers slowly</p>`,
  '/download': `<!doctype html><title>Download</title><p>The downloads page</p>
    <a href="/file.bin">Get the file</a>`,
  // A button below the fold, and one that no scrolling brings into view.
  '/tall': `<!doctype html><title>Tall</title>
    <p>Top of the page</p><div style="height: 3000px"></div>
    <button onclick="document.body.append('Saved below')">Save below</button>
    <button style="position: fixed; top: -200px; left: 0">Out of reach</button>`,
  // Two identically named buttons, far apart in the page, with plenty between them.
  '/many': `<!doctype html><title>Many</title>
    <button>Save</button><button>Cancel</button><button>Unique</button>
    ${Array.from({ length: 20 }, (_, i) => `<p>Line ${i}</p>`).join('')}
    <button>Save</button>`,
  // A form that says its error on one line across the whole page, just below its button.
  '/signup-error': `<!doctype html><title>Sign up</title>
    <nav><a href="/">Home</a> <a href="/dashboard">Pricing</a></nav>
    <main><h1>Create your account</h1>
    <form onsubmit="event.preventDefault()">
      <p><label for="name">Name</label> <input id="name"></p>
      <p><label for="email">Email</label> <input id="email"></p>
      <p><label for="password">Password</label> <input id="password" type="password"></p>
      <button>Create account</button>
    </form>
    <p role="status">Please enter a valid email address.</p></main>`,
  // The same error across the whole page, with its text in the middle or at the right.
  ...Object.fromEntries(
    ['center', 'right'].map((align) => [
      `/error-${align}`,
      `<!doctype html><title>Sign up</title><main><h1>Create your account</h1>
        <button>Create account</button>
        <p role="status" style="text-align:${align}">Please enter a valid email address.</p></main>`,
    ]),
  ),
  // Sections that fade in once scrolled to, a counter that counts up then, a lazy image that
  // loads then, a section that never shows, and text cut away by its box's overflow.
  '/reveal': `<!doctype html><title>Reveal</title>
    <style>
      .fade { opacity: 0; transition: opacity 0.2s }
      .fade.in { opacity: 1 }
      .spacer { height: 2400px }
    </style>
    <h1>Make your portfolio</h1>
    <div class="spacer"></div>
    <section class="fade" id="join"><p id="count">Join 0+ UXers</p>
      <img loading="lazy" src="/pic.png" width="40" height="40" alt="Avatar"></section>
    <div class="spacer"></div>
    <section class="fade never"><p>Never shown</p></section>
    <div style="overflow: hidden; height: 20px"><div style="height: 40px"></div><p>Clipped away</p></div>
    <script>
      const io = new IntersectionObserver((entries) => entries.forEach((e) => {
        if (e.isIntersecting && !e.target.classList.contains('never')) e.target.classList.add('in');
      }));
      document.querySelectorAll('.fade').forEach((s) => io.observe(s));
      // The counter shows its number once the lazy image has loaded.
      document.querySelector('img').addEventListener('load', () => {
        document.getElementById('count').textContent = 'Join 1200+ UXers';
      });
    </script>`,
  // The same button twice: one at the top, and a copy far below the fold.
  '/twice': `<!doctype html><title>Twice</title>
    <button onclick="document.body.append('Generating')">Generate</button>
    <div style="height: 3000px"></div>
    <button>Generate</button>`,
  // A dropzone: a styled label in front of a hidden file input that takes several files.
  '/upload-label': `<!doctype html><meta charset="utf-8"><title>Upload</title>
    <style>#cv { display: none } .drop { display: inline-block; padding: 24px; border: 2px dashed #888 }</style>
    <label class="drop" for="cv">Upload résumé</label>
    <input id="cv" type="file" multiple>
    <p id="out"></p>
    <script>document.getElementById('cv').addEventListener('change', (e) => {
      document.getElementById('out').textContent =
        'Got ' + [...e.target.files].map((f) => f.name + ' (' + f.size + ' bytes)').join(', ');
    })</script>`,
  // A button whose script opens the file chooser of a hidden, unlabelled single-file input.
  '/upload-button': `<!doctype html><title>Upload</title>
    <input id="f" type="file" style="display:none">
    <button onclick="document.getElementById('f').click()">Choose file</button>
    <button>Nothing</button>
    <p id="out"></p>
    <script>document.getElementById('f').addEventListener('change', (e) => {
      document.getElementById('out').textContent = 'Chose ' + e.target.files[0].name;
    })</script>`,
  // A visible single-file input.
  '/upload-single': `<!doctype html><title>Upload</title>
    <label for="photo">Photo</label> <input id="photo" type="file">`,
  // Work that takes about 7 s, longer than the default wait.
  '/slow-ready': `<!doctype html><title>Slow</title><p>Generating…</p>
    <script>setTimeout(() => document.body.append('Ready'), 7_000)</script>`,
  // Counts its own loads in this tab.
  '/count': `<!doctype html><title>Count</title><p id="n"></p>
    <script>const n = Number(sessionStorage.getItem('loads') || 0) + 1;
      sessionStorage.setItem('loads', String(n));
      document.getElementById('n').textContent = 'Loads: ' + n;</script>`,
  // An editor with a preview iframe at a known place (its document starts at 110, 160: 100 + 4 px
  // border + 6 px padding), a cross-site frame (another port on localhost: Chromium runs it in
  // its own process), and a template switch that restyles the preview after 1.5 s, with the
  // preview marked as restyling meanwhile. Content below the first screen of the preview and
  // of the page.
  '/editor': `<!doctype html><title>Editor</title>
    <style>body { margin: 0 } iframe { position: absolute }
      .preview { left: 100px; top: 150px; width: 600px; height: 300px; border: 4px solid #333; padding: 6px }
      .remote { left: 800px; top: 150px; width: 400px; height: 200px; border: 0 }</style>
    <h1 style="margin: 8px">Editor</h1>
    <button style="position: absolute; left: 8px; top: 60px" onclick="restyle()">Template B</button>
    <iframe class="preview" title="Preview" src="/preview"></iframe>
    <iframe class="remote" src="REMOTE_ORIGIN/remote"></iframe>
    <div style="height: 2000px"></div><p>Page bottom</p>
    <script>function restyle() {
      const frame = document.querySelector('iframe.preview');
      frame.classList.add('preview--restyling');
      setTimeout(() => {
        frame.contentDocument.body.style.background = '#fde';
        frame.contentDocument.querySelector('h1').textContent = "Hi, I'm Nadia (template B)";
        frame.classList.remove('preview--restyling');
      }, 1500);
    }</script>`,
  '/preview': `<!doctype html><title>Preview</title>
    <style>body { margin: 0; font: 16px sans-serif } h1 { margin: 0; height: 40px; font-size: 24px }</style>
    <h1>Hi, I'm Nadia</h1>
    <button onclick="document.body.append('Message sent')">Contact</button>
    <div style="height: 1200px"></div><p id="deep">Deep in the preview</p>`,
  '/remote': `<!doctype html><title>Remote</title><style>body { margin: 0 }</style>
    <p style="margin: 0">Remote frame</p>
    <button onclick="document.body.append('Remote clicked')">Remote button</button>`,
  // Frames that are there but not all seen: one almost transparent, one in a box that cuts it
  // off after 60 px, one with a button below its first screen too, and one far below the fold
  // whose text fades in once scrolled to. A marker halfway down tells where the page is scrolled.
  '/frames-seen': `<!doctype html><title>Frames seen</title>
    <style>body { margin: 0 } iframe { border: 0; display: block }</style>
    <h1 style="margin: 8px">Frames seen</h1>
    <iframe class="faint" style="opacity: 0.05; width: 400px; height: 100px"
      srcdoc="<p>Faint text</p>"></iframe>
    <div style="overflow: hidden; height: 60px"><iframe class="cut" style="width: 400px; height: 300px"
      srcdoc="<style>body { margin: 0 } p { margin: 0; height: 20px }</style><p>Shown part</p><div style='height: 150px'></div><p>Cut part</p>"></iframe></div>
    <iframe class="twice" style="width: 400px; height: 100px"
      srcdoc="<style>body { margin: 0 }</style><button>Publish</button><div style='height: 600px'></div><button>Publish</button>"></iframe>
    <p style="position: absolute; top: 1500px; margin: 0">Middle marker</p>
    <div style="height: 2400px"></div>
    <iframe class="fade" style="width: 400px; height: 120px"
      srcdoc="<style>.f { opacity: 0; transition: opacity 0.2s } .f.in { opacity: 1 }</style><p class='f'>Faded in</p><script>new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) e.target.classList.add('in'); })).observe(document.querySelector('.f'));</script>"></iframe>
    <p>Page end</p>`,
  // Text and buttons in frames a step may forget, or name wrongly: one with an ID, one with a test
  // ID, one inside another, three that say the same, and one nobody sees.
  '/hints': `<!doctype html><title>Hints</title>
    <style>iframe { width: 300px; height: 80px }</style>
    <p>Page text</p>
    <iframe id="contact" srcdoc="<h2>Get in touch</h2><button>Send</button>"></iframe>
    <iframe data-testid="promo" class="box" srcdoc="<p>Promo text</p>"></iframe>
    <iframe class="box shell" srcdoc="<iframe class='box' title='Inner box' srcdoc='<p>Deep text</p>'></iframe>"></iframe>
    <iframe class="a" srcdoc="<p>Hey</p>"></iframe><iframe class="b" srcdoc="<p>Hey</p>"></iframe>
    <iframe class="c" srcdoc="<p>Hey</p>"></iframe>
    <iframe class="hidden" style="display: none" srcdoc="<p>Hidden frame text</p>"></iframe>`,
  // Client logos that are images only (an <img> with alt text and an <svg> with a label), a
  // decorative image, an inline one, social links, and a preview frame with a logo and a link.
  '/media': `<!doctype html><title>Media</title>
    <h1>Ada Lovelace</h1>
    <section class="clients"><h2>Clients</h2>
      <img src="/pic.png" alt="Acme logo" width="80" height="40">
      <svg role="img" aria-label="Globex" width="60" height="30"><rect width="60" height="30"/></svg>
      <img src="/pic.png" alt="" width="10" height="10">
      <img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" alt="Inline badge" width="20" height="20">
    </section>
    <footer><a href="https://www.linkedin.com/in/ada">LinkedIn</a> <a href="/about">About</a>
      <a href="https://twitter.com/ada"><img src="/pic.png" alt="Twitter" width="16" height="16"></a></footer>
    <iframe class="preview" data-test="preview" style="width: 400px; height: 120px"
      srcdoc="<img src='/pic.png' alt='Frame logo' width='30' height='30'><a href='https://ada.example/'>Site</a>"></iframe>`,
  // A generator that makes a page at a URL of its own, which only this page can show: loading
  // that URL afresh answers 404.
  '/make': `<!doctype html><title>Make</title>
    <button onclick="history.pushState({}, '', '/generated/' + Math.random().toString(36).slice(2));
      document.body.innerHTML = '<h1>Your generated page</h1>'">Generate</button>`,
  // Sample content that must not be there: logos that are images only, a client in a tagline,
  // and one in a preview frame; text that shows up a moment late; a page that renders late, with
  // only an image; and one that never shows anything.
  '/absence': `<!doctype html><title>Absence</title>
    <h1>Portfolio</h1>
    <section class="clients"><img src="/pic.png" alt="Acme logo" width="40" height="20">
      <svg role="img" aria-label="Globex" width="40" height="20"><rect width="40" height="20"/></svg></section>
    <p class="tagline">Trusted by Initech</p>
    <iframe class="preview" style="width: 300px; height: 80px"
      srcdoc="<img src='/pic.png' alt='Hooli' width='20' height='20'>"></iframe>`,
  '/late-text': `<!doctype html><title>Late text</title><p>Ready</p>
    <script>setTimeout(() => document.body.append('Late sample'), 400)</script>`,
  '/slow-render': `<!doctype html><title>Slow render</title>
    <script>setTimeout(() => { document.body.innerHTML = '<img src="/pic.png" alt="Acme logo" width="20" height="20">'; }, 600)</script>`,
  '/blank': `<!doctype html><title>Blank</title>`,
  // Frames past what an absence check used to read, one that renders late, one that never shows
  // anything, and one whose document cannot be read (it breaks what reading it needs).
  '/nine-frames': `<!doctype html><title>Nine frames</title><p>Frames</p>
    ${Array.from({ length: 9 }, (_, i) => `<iframe class="f${i + 1}" style="width: 120px; height: 40px" srcdoc="<p>${i === 8 ? 'Sample client' : `Frame ${i + 1}`}</p>"></iframe>`).join('')}`,
  '/many-frames': `<!doctype html><title>Many frames</title><p>Frames</p>
    <section class="about"><p>About me</p></section>
    ${Array.from({ length: 21 }, (_, i) => `<iframe style="width: 60px; height: 30px" srcdoc="<p>F${i}</p>"></iframe>`).join('')}`,
  '/late-frame': `<!doctype html><title>Late frame</title><p>Preview</p>
    <iframe class="late" style="width: 300px; height: 80px"
      srcdoc="<body><script>setTimeout(() => { document.body.innerHTML = '<p>Late client</p>'; }, 1500)</script></body>"></iframe>`,
  '/empty-frame': `<!doctype html><title>Empty frame</title><p>Preview</p>
    <iframe class="empty" style="width: 300px; height: 80px" srcdoc="<body></body>"></iframe>`,
  // What real pages carry and nobody reads: a 1×1 tracking frame, and a blank placeholder frame.
  // A 1×1 frame that stays empty, one that cannot be read and a blank placeholder: none can be
  // judged, and none shows anything to read.
  '/trackers': `<!doctype html><title>Trackers</title><p>Portfolio</p>
    <iframe class="pixel" style="width: 1px; height: 1px; border: 0" srcdoc="<body></body>"></iframe>
    <iframe class="pixel-broken" style="width: 1px; height: 1px; border: 0"
      srcdoc="<p>x</p><script>window.getComputedStyle = () => { throw new Error('no'); };</script>"></iframe>
    <iframe class="widget" style="width: 300px; height: 80px"></iframe>`,
  // What tiny frames show is still read: a 1×1 frame with text, and a thin one people can read.
  '/pixel-text': `<!doctype html><title>Pixel text</title><p>Portfolio</p>
    <iframe class="pixel" style="width: 1px; height: 1px; border: 0" srcdoc="<p>Sample tracker</p>"></iframe>`,
  '/thin-frame': `<!doctype html><title>Thin frame</title><p>Portfolio</p>
    <iframe class="thin" style="width: 300px; height: 15px; border: 0"
      srcdoc="<body style='margin: 0; font: 12px/14px sans-serif'>Forbidden</body>"></iframe>`,
  // A blank frame a script fills only after the 1 s watch would have ended.
  '/written-late': `<!doctype html><title>Written late</title><p>Portfolio</p>
    <iframe class="written" style="width: 300px; height: 80px"></iframe>
    <script>setTimeout(() => {
      document.querySelector('.written').contentDocument.body.innerHTML = '<p>Sample written</p>';
    }, 1500)</script>`,
  // Custom elements: text, an image and a frame in open shadow roots, slotted text, and one that
  // shows only what a closed shadow root holds.
  '/shadow': `<!doctype html><title>Shadow</title><p>Portfolio</p>
    <x-banner></x-banner><x-logo></x-logo><x-card><span>Slotted sample</span></x-card>
    <x-preview></x-preview>
    <script>
      const open = (name, html) => customElements.define(name, class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = html; }
      });
      open('x-banner', '<p>Forbidden</p>');
      open('x-logo', '<img src="/pic.png" alt="Shadow logo" width="20" height="20">');
      open('x-card', '<div class="card"><slot></slot></div>');
      open('x-preview', '<iframe class="shadowed" style="width: 300px; height: 60px" srcdoc="<p>Shadow frame text</p>"></iframe>');
    </script>`,
  // Closed shadow roots, which only CDP reaches: one that shows a word its light placeholder does
  // not, one in a frame, one too transparent to see, and a plain CSS icon that has none.
  '/closed': `<!doctype html><title>Closed</title><p class="intro">Portfolio</p>
    <x-chat>placeholder</x-chat>
    <x-ghost style="opacity: 0"></x-ghost>
    <x-icon style="display: inline-block; width: 24px; height: 24px; background: #333"></x-icon>
    <iframe class="chat" style="width: 300px; height: 60px" srcdoc="<x-note></x-note><script>
      customElements.define('x-note', class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<p>Framed secret</p>'; }
      });</script>"></iframe>
    <script>
      const closed = (name, html) => customElements.define(name, class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = html; }
      });
      closed('x-chat', '<p>Forbidden</p>');
      closed('x-ghost', '<p>Ghost secret</p>');
      customElements.define('x-icon', class extends HTMLElement {});
    </script>`,
  // Closed-root text that shows only from 200 to 800 ms after load, and an iframe slotted into a
  // section of a shadow root.
  '/closed-flash': `<!doctype html><title>Closed flash</title><p>Portfolio</p><x-flash></x-flash>
    <script>
      customElements.define('x-flash', class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: 'closed' });
          root.innerHTML = '<p>Quiet</p>';
          setTimeout(() => { root.innerHTML = '<p>Flash secret</p>'; }, 200);
          setTimeout(() => { root.innerHTML = '<p>Quiet</p>'; }, 800);
        }
      });
    </script>`,
  '/slotted-frame': `<!doctype html><title>Slotted frame</title><p>Portfolio</p>
    <x-pane><iframe style="width: 300px; height: 60px" srcdoc="<p>Slotted frame text</p>"></iframe></x-pane>
    <script>
      customElements.define('x-pane', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<section class="inner"><slot></slot></section>';
        }
      });
    </script>`,
  // A page in another site with a closed root, for a frame in a process of its own.
  '/oop': `<!doctype html><title>OOP</title><p>Portfolio</p>
    <iframe class="remote" style="width: 300px; height: 80px" src="REMOTE_ORIGIN/closed-remote"></iframe>`,
  '/closed-remote': `<!doctype html><p>Remote page</p><x-remote></x-remote>
    <script>
      customElements.define('x-remote', class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: 'closed' }).innerHTML = '<p>Forbidden remote</p>'; }
      });
    </script>`,
  // Labels by reference, in the page and in a shadow root, named by text nobody sees.
  '/labelled': `<!doctype html><title>Labelled</title>
    <p id="label">Safe</p><button aria-labelledby="label">OK</button>
    <span id="hidden-name" hidden>Hidden name</span><button aria-labelledby="hidden-name">Go</button>
    <x-form></x-form>
    <script>
      customElements.define('x-form', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML =
            '<span id="n" hidden>Shadow name</span><button aria-labelledby="n">Send</button>';
        }
      });
    </script>`,
  // Opacity through the composed tree: a frame in a transparent host, a transparent slot.
  '/composed': `<!doctype html><title>Composed</title><p>Portfolio</p>
    <x-faded style="opacity: 0"></x-faded>
    <x-slotted><span aria-label="Slot label">Slot text</span></x-slotted>
    <script>
      customElements.define('x-faded', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML =
            '<iframe style="width: 300px; height: 60px" srcdoc="<p>Faded frame text</p>"></iframe>';
        }
      });
      customElements.define('x-slotted', class extends HTMLElement {
        connectedCallback() {
          this.attachShadow({ mode: 'open' }).innerHTML = '<slot style="display: block; opacity: 0"></slot>';
        }
      });
    </script>`,
  // Frames that are not where a scoped check looks, and too many that are.
  '/frames-elsewhere': `<!doctype html><title>Frames elsewhere</title>
    <section class="about"><p>About me</p></section>
    ${Array.from({ length: 201 }, (_, i) => `<iframe style="width: 20px; height: 20px" srcdoc="<p>F${i}</p>"></iframe>`).join('')}`,
  '/frames-inside': `<!doctype html><title>Frames inside</title>
    <section class="gallery"><p>Gallery</p>
    ${Array.from({ length: 21 }, (_, i) => `<iframe style="width: 30px; height: 30px" srcdoc="<p>G${i}</p>"></iframe>`).join('')}</section>`,
  '/broken-frame': `<!doctype html><title>Broken frame</title><p>Preview</p>
    <iframe class="broken" style="width: 300px; height: 80px"
      srcdoc="<p>Sample inside</p><script>window.getComputedStyle = () => { throw new Error('no'); };</script>"></iframe>`,
  // What an absence check sees: its target's own label or image, and what is transparent.
  '/roots': `<!doctype html><title>Roots</title>
    <button aria-label="Forbidden">Ready</button>
    <img class="logo" src="/pic.png" alt="Acme logo" width="40" height="20">
    <div style="opacity: 0"><p>Hidden sample</p></div>
    <p style="opacity: 0.05">Faint sample</p>
    <img src="/pic.png" alt="Ghost logo" width="40" height="20" style="opacity: 0">
    <section style="opacity: 0"><span aria-label="Ghost label">x</span></section>`,
  // Attribute values HTML compares with and without case, and one longer than what is saved.
  '/case': `<!doctype html><title>Case</title>
    <input data-k="a" type="TEXT" aria-label="A">
    <input data-k="b" type="checkbox" aria-label="B">
    <div data-k="c" data-kind="X" lang="EN-us">Cee</div>
    <p data-k="d" data-name="É">Dee</p>
    <svg data-k="e" role="img" aria-label="E" type="TEXT" width="10" height="10"><rect width="10" height="10"/></svg>
    <a data-k="f" href="/x" data-long="${'a'.repeat(130)}b">Long</a>`,
  '/agent': `<!doctype html><title>Agent</title>
    <meta name="viewport" content="width=device-width">
    <p id="agent"></p>
    <script>
      document.getElementById('agent').textContent = [
        navigator.userAgent,
        navigator.maxTouchPoints > 0 ? 'has-touch' : 'no-touch',
        'width-' + innerWidth,
      ].join(' ');
    </script>`,
};

/** A 1 × 1 PNG. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** How often `/flaky` was asked for: it answers 500 from the second time on. */
let flakyHits = 0;

/** Where the cross-site frame of `/editor` comes from: a second server, as `localhost`. */
let remoteOrigin = '';

/** A port nothing listens on: one the system handed out and that was closed again. */
let closedPort = 0;
const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

const serve = () =>
  new Promise<Server>((resolve) => {
    const server = createServer((request, response) => {
      const path = new URL(request.url ?? '/', 'http://x').pathname;
      if (path === '/to-file') {
        response.writeHead(302, { location: 'file:///etc/hostname' });
        return response.end();
      }
      if (path === '/file.bin') {
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="file.bin"',
        });
        return response.end('file');
      }
      if (path === '/pic.png') {
        response.writeHead(200, { 'content-type': 'image/png' });
        return response.end(PIXEL);
      }
      if (path === '/moved') {
        response.writeHead(302, { location: '/missing' });
        return response.end();
      }
      if (path === '/flaky') {
        flakyHits++;
        response.writeHead(flakyHits > 1 ? 500 : 200, { 'content-type': 'text/html' });
        return response.end('<p>Flaky</p>');
      }
      const html = pages[path]
        ?.replace('CLOSED_PORT', String(closedPort))
        .replace('REMOTE_ORIGIN', remoteOrigin);
      const send = () => {
        response.writeHead(html ? 200 : 404, { 'content-type': 'text/html' });
        response.end(html ?? '<p>Not found</p>');
      };
      if (path === '/hang') return;
      if (path === '/slow-missing') setTimeout(send, 500);
      // Long after the click returned, and after the next step's own wait would be over.
      else if (path === '/late-missing') setTimeout(send, 6_000);
      else if (path === '/slow-page') setTimeout(send, 8_000);
      else send();
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });

describe('where a press shows in the video', () => {
  const view = { width: 402, height: 681 };
  /** A phone in a browser that draws it at the screen's origin: Chromium's headless shell. */
  const shell = { mobile: true, atOrigin: true };
  /** A phone in a browser with windows of its own: Chrome's headless mode, or headed. */
  const windowed = { mobile: true, atOrigin: false };
  const press = {
    type: 'pointerdown' as const,
    at: 0,
    x: 101.7,
    y: 91.5,
    clientX: 250,
    clientY: 225,
    scale: 0.4069,
    windowX: 0,
    windowY: 0,
  };

  it('is the press on the widget, which is the frame, when it checks out', () => {
    // A page laid out 980 wide on a phone, shown at 0.41: 25% across, not 62%.
    expect(framePoint(press, view, shell)).toEqual({ x: 101.7, y: 91.5 });
    // Zoomed in twice and moved 30 and 20 along: (216 - 30) × 2.
    expect(
      framePoint({ ...press, x: 372, y: 380, clientX: 216, clientY: 210, scale: 2 }, view, shell),
    ).toEqual({ x: 372, y: 380 });
  });

  it('is nothing when it is not certain', () => {
    const { x: _x, ...noScreen } = press;
    const { scale: _scale, ...noScale } = press;
    // A key, or an observer that could not read every number.
    expect(framePoint(noScreen, view, shell)).toBeUndefined();
    expect(framePoint(noScale, view, shell)).toBeUndefined();
    expect(framePoint({ ...press, scale: 0 }, view, shell)).toBeUndefined();
    // A widget not at the screen's origin: a window Playwright did not emulate.
    expect(framePoint({ ...press, windowX: 300 }, view, shell)).toBeUndefined();
    expect(framePoint({ ...press, windowY: 200 }, view, shell)).toBeUndefined();
    // A toolbar above the page: the screen point is below where the layout point allows.
    expect(
      framePoint({ ...press, x: 250, y: 305, clientX: 250, clientY: 225, scale: 1 }, view, shell),
    ).toBeUndefined();
    // Outside the frame.
    expect(framePoint({ ...press, x: 403.5 }, view, shell)).toBeUndefined();
    expect(framePoint({ ...press, y: -2 }, view, shell)).toBeUndefined();
  });

  it('is nothing on a phone in a browser with windows of its own', () => {
    // Zoomed in twice and moved to 30,100: the frame shows the press at (216 - 30) × 2 and
    // (300 - 100) × 2. A headed window, at the screen's origin too, has the browser's toolbar
    // above the page, 87 px here: the screen point is below the frame's, and still passes every
    // check, since the visual viewport moved down could account for it.
    const headedPress = { ...press, x: 372, y: 487, clientX: 216, clientY: 300, scale: 2 };
    expect(framePoint(headedPress, view, shell)).toEqual({ x: 372, y: 487 });
    expect(framePoint(headedPress, view, windowed)).toBeUndefined();
    expect(framePoint(press, view, windowed)).toBeUndefined();
    // Chrome's headless mode: its window at 10,10 and its toolbar 87 px high, while a phone's
    // emulation says the window is at 0,0.
    expect(
      framePoint(
        { ...press, x: 60.9, y: 146.8, clientX: 121.2, clientY: 118.5, scale: 0.4204 },
        view,
        windowed,
      ),
    ).toBeUndefined();
  });

  it('is the layout point on a desktop shown at scale 1, in any browser', () => {
    // Chrome's headless mode: the screen point is off by the window and its toolbar.
    const chrome = { ...press, x: 131.2, y: 215.5, clientX: 121.2, clientY: 118.5, scale: 1 };
    const desktop = { width: 1280, height: 800 };
    for (const atOrigin of [true, false])
      expect(framePoint(chrome, desktop, { mobile: false, atOrigin })).toEqual({
        x: 121.2,
        y: 118.5,
      });
    // Zoomed: where the visual viewport is cannot be told.
    expect(
      framePoint({ ...chrome, scale: 2 }, desktop, { mobile: false, atOrigin: true }),
    ).toBeUndefined();
    // Outside the frame, or no layout point read.
    expect(
      framePoint({ ...chrome, clientX: 1282 }, desktop, { mobile: false, atOrigin: true }),
    ).toBeUndefined();
    const { clientY: _clientY, ...noLayout } = chrome;
    expect(framePoint(noLayout, desktop, { mobile: false, atOrigin: true })).toBeUndefined();
  });
});

describe('the visual viewport a screenshot is placed with', () => {
  const phone = { scale: 402 / 980, x: 0, y: 0 };
  const zoomed = { scale: 2, x: 30, y: 20 };

  it('is the one measured with the boxes, while the page shows at its scale', () => {
    expect(visualOf(phone, phone.scale, false)).toEqual(phone);
    expect(visualOf(zoomed, 2, false)).toEqual(zoomed);
    // A full-page screenshot shows the layout: placed while all of it shows at once.
    expect(visualOf(phone, phone.scale, true)).toEqual(phone);
    expect(visualOf({ scale: 1, x: 0, y: 0 }, 1, true)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  it('is nothing when where the boxes show cannot be told for sure', () => {
    // Not measured, or the scale not read again.
    expect(visualOf(undefined, 1, false)).toBeUndefined();
    expect(visualOf(phone, undefined, false)).toBeUndefined();
    // Zoomed while the boxes were measured.
    expect(visualOf(phone, 1, false)).toBeUndefined();
    // A full-page screenshot of a page zoomed in, or moved.
    expect(visualOf(zoomed, 2, true)).toBeUndefined();
    expect(visualOf({ scale: 2, x: 0, y: 0 }, 2, true)).toBeUndefined();
    expect(visualOf({ scale: 1, x: 0, y: 5 }, 1, true)).toBeUndefined();
  });
});

describe('mobile device profile', () => {
  it('is an iPhone Playwright knows', () => {
    const profile = devices[MOBILE_DEVICE];
    expect(MOBILE_DEVICE).toMatch(/^iPhone /);
    expect(profile?.userAgent).toContain('iPhone');
    expect(profile?.hasTouch).toBe(true);
  });

  it('is what reports call the mobile device', () => {
    expect(deviceLabel('mobile')).toBe(`${MOBILE_DEVICE} (Chromium)`);
    expect(deviceLabel('desktop')).toBe('Desktop');
  });
});

// A display to open a headed browser on; without one, the test that needs it is skipped.
const display = await Effect.runPromise(
  Effect.gen(function* () {
    return Option.getOrUndefined(yield* Config.option(Config.NonEmptyString('DISPLAY')));
  }),
);

// Skipped, not failed, on machines without a browser: doctor is the place that reports that.
const found = await Effect.runPromise(
  Effect.gen(function* () {
    return yield* (yield* Browser).detect;
  }).pipe(
    Effect.provide(BrowserPlaywright),
    Effect.orElseSucceed(() => undefined),
  ),
);
if (!found) {
  console.warn(
    'Skipping the real-browser test: no Chrome, Edge or Playwright Chromium could be launched.',
  );
}

describe.skipIf(!found)('a real run in a real browser', () => {
  let server: Server;
  let remote: Server;
  let url: string;
  beforeAll(async () => {
    closedPort = await freePort();
    server = await serve();
    remote = await serve();
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    remoteOrigin = `http://localhost:${(remote.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => remote.close(() => resolve()));
  });

  it.live(
    'never opens or captures a page that is not http or https',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const hostname = (yield* fs
          .readFileString('/etc/hostname')
          .pipe(Effect.orElseSucceed(() => ''))).trim();
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const click = (id: string, name: string) => ({
            id,
            title: id,
            steps: [
              { action: 'goto', url: '/local' },
              { action: 'click', target: { role: 'link', name } },
              { action: 'screenshot', name: 'after' },
            ] as const,
          });
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'goto-file',
                title: 'goto a file',
                steps: [
                  { action: 'goto', url: 'file:///etc/hostname' },
                  { action: 'screenshot', name: 'after' },
                ],
              },
              {
                id: 'goto-data',
                title: 'goto data',
                steps: [{ action: 'goto', url: 'data:text/html,<p>from data</p>' }],
              },
              click('link-file', 'Hostname'),
              click('link-data', 'Data'),
              click('link-script', 'Script'),
              {
                id: 'redirect-file',
                title: 'A redirect to a file',
                steps: [{ action: 'goto', url: '/to-file' }],
              },
              {
                // Chromium itself refuses a page's own navigation to a file: nothing happens.
                id: 'script-file',
                title: 'A script that opens a file',
                steps: [
                  { action: 'goto', url: '/local' },
                  { action: 'click', target: { role: 'button', name: 'Open file' } },
                  { action: 'expectUrl', includes: '/local' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['goto-file', 'blocked'],
            ['goto-data', 'blocked'],
            ['link-file', 'blocked'],
            ['link-data', 'blocked'],
            ['link-script', 'blocked'],
            ['redirect-file', 'blocked'],
            ['script-file', 'passed'],
          ]);
          expect(byId['goto-file']?.reason).toBe(
            'Step 1 (goto file:///etc/hostname): Refused to open a file: URL; only http and https pages are tested.',
          );
          expect(byId['goto-data']?.reason).toContain('Refused to open a data: URL');
          expect(byId['link-file']?.reason).toBe(
            'Step 2 (click link "Hostname"): It links to a file: URL, so it was not clicked; only http and https pages are tested.',
          );
          expect(byId['link-data']?.reason).toContain('It links to a data: URL');
          expect(byId['link-script']?.reason).toContain('It links to a javascript: URL');
          // No "after" screenshot anywhere: every refused case stopped before it.
          for (const id of ['goto-file', 'goto-data', 'link-file', 'link-data', 'link-script'])
            expect(byId[id]?.evidence.some((file) => file.includes('after'))).toBe(false);

          // Nothing in the run folder holds the file's contents.
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          if (hostname !== '') {
            for (const file of ['job.json', 'ledger.json', 'report.html']) {
              const text = (yield* fs.readFileString(path.join(dir, file))).replaceAll(
                'file:///etc/hostname',
                '',
              );
              expect(text).not.toContain(hostname);
            }
          }
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'uploads through hidden inputs and file choosers, waits long, and reloads',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        yield* fs.makeDirectory(path.join(root, 'fixtures'));
        const resume = path.join(root, 'fixtures', 'resume.pdf');
        const photo = path.join(root, 'fixtures', 'photo.png');
        yield* fs.writeFileString(resume, '%PDF-1.4\n%%EOF\n');
        yield* fs.writeFile(photo, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        const uploads = [
          { path: 'fixtures/resume.pdf', absolute: resume, size: 15 },
          { path: 'fixtures/photo.png', absolute: photo, size: 7 },
        ];
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const both = ['fixtures/resume.pdf', 'fixtures/photo.png'];
          const jobId = yield* engine.startRun(
            {
              version: 1,
              url,
              cases: [
                {
                  id: 'hidden-input',
                  title: 'A hidden input behind a label',
                  steps: [
                    { action: 'goto', url: '/upload-label' },
                    { action: 'upload', target: { label: 'Upload résumé' }, files: both },
                    {
                      action: 'expectText',
                      text: 'Got resume.pdf (15 bytes), photo.png (7 bytes)',
                    },
                  ],
                },
                {
                  id: 'chooser',
                  title: 'A button that opens the file chooser',
                  steps: [
                    { action: 'goto', url: '/upload-button' },
                    {
                      action: 'upload',
                      target: { role: 'button', name: 'Choose file' },
                      files: ['fixtures/resume.pdf'],
                    },
                    { action: 'expectText', text: 'Chose resume.pdf' },
                  ],
                },
                {
                  id: 'chooser-too-many',
                  title: 'Two files for a single-file chooser',
                  steps: [
                    { action: 'goto', url: '/upload-button' },
                    {
                      action: 'upload',
                      target: { role: 'button', name: 'Choose file' },
                      files: both,
                    },
                  ],
                },
                {
                  id: 'input-too-many',
                  title: 'Two files for a single-file input',
                  steps: [
                    { action: 'goto', url: '/upload-single' },
                    { action: 'upload', target: { label: 'Photo' }, files: both },
                  ],
                },
                {
                  id: 'no-input',
                  title: 'A button that opens nothing',
                  steps: [
                    { action: 'goto', url: '/upload-button' },
                    {
                      action: 'upload',
                      target: { role: 'button', name: 'Nothing' },
                      files: ['fixtures/resume.pdf'],
                      timeoutMs: 1_000,
                    },
                  ],
                },
                {
                  id: 'slow-default',
                  title: 'Slow work with the default wait',
                  steps: [
                    { action: 'goto', url: '/slow-ready' },
                    { action: 'expectText', text: 'Ready' },
                  ],
                },
                {
                  id: 'slow-long',
                  title: 'Slow work with a longer wait',
                  steps: [
                    { action: 'goto', url: '/slow-ready' },
                    { action: 'expectText', text: 'Ready', timeoutMs: 10_000 },
                  ],
                },
                {
                  id: 'reload',
                  title: 'A reload loads the page again',
                  steps: [
                    { action: 'goto', url: '/count' },
                    { action: 'expectText', text: 'Loads: 1' },
                    { action: 'reload' },
                    { action: 'expectText', text: 'Loads: 2' },
                  ],
                },
                {
                  id: 'reload-error',
                  title: 'A reload that gets an HTTP error',
                  steps: [{ action: 'goto', url: '/flaky' }, { action: 'reload' }],
                },
              ],
            },
            { uploads },
          );
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['hidden-input', 'passed'],
            ['chooser', 'passed'],
            ['chooser-too-many', 'blocked'],
            ['input-too-many', 'blocked'],
            ['no-input', 'blocked'],
            ['slow-default', 'failed'],
            ['slow-long', 'passed'],
            ['reload', 'passed'],
            ['reload-error', 'failed'],
          ]);
          expect(byId['chooser-too-many']?.reason).toBe(
            'Step 2 (upload resume.pdf, photo.png to button "Choose file"): The file chooser that button "Choose file" opens takes one file, but 2 were given.',
          );
          expect(byId['input-too-many']?.reason).toBe(
            'Step 2 (upload resume.pdf, photo.png to label "Photo"): The file input for label "Photo" takes one file, but 2 were given.',
          );
          expect(byId['no-input']?.reason).toBe(
            'Step 2 (upload resume.pdf to button "Nothing"): No file input or file chooser for button "Nothing" within 1 s.',
          );
          expect(byId['slow-default']?.reason).toBe(
            'Step 2 (expectText "Ready"): The text "Ready" did not appear within 5 s.',
          );
          expect(byId['reload-error']?.reason).toBe('Step 2 (reload): The page returned HTTP 500.');
          // Names and sizes, never contents; and a screenshot after the upload.
          expect(byId['hidden-input']?.steps?.find((s) => s.index === 2)?.files).toEqual([
            { name: 'resume.pdf', size: 15 },
            { name: 'photo.png', size: 7 },
          ]);
          expect(byId['chooser']?.shots).toEqual([
            expect.objectContaining({ name: 'step2-upload', kind: 'step', step: 2 }),
            expect.objectContaining({ name: 'step3-expectText', kind: 'step', step: 3 }),
          ]);
          // The button the chooser came from has its box on the screenshot.
          expect(byId['chooser']?.shots?.[0]?.target).toBeDefined();
          // The files are never copied into the run folder.
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const all = yield* fs.readDirectory(dir, { recursive: true });
          expect(all.some((file) => /resume|photo/.test(file))).toBe(false);
          const report = yield* fs.readFileString(path.join(dir, 'report.html'));
          expect(report).toContain('Reload the page');
          expect(report).toContain('(waited up to 10 s)');
          expect(report).toContain('<code>resume.pdf</code>');
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );

  it.live(
    'maps outcomes to statuses and saves the ledger and screenshots on disk',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'login',
                title: 'Signing in reaches the dashboard',
                steps: [
                  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
                  { action: 'click', target: { role: 'button', name: 'Sign in' } },
                  { action: 'expectUrl', includes: '/dashboard' },
                  { action: 'expectText', text: 'Signed in' },
                  { action: 'screenshot', name: 'dashboard' },
                ],
              },
              {
                id: 'missing',
                title: 'A missing page',
                steps: [{ action: 'goto', url: '/missing' }],
              },
              {
                id: 'broken-link',
                title: 'A link to a missing page',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'Broken' } },
                ],
              },
              {
                id: 'redirect',
                title: 'A link that redirects to a missing page',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'Moved' } },
                ],
              },
              {
                id: 'slow',
                title: 'A link to a missing page that is slow to answer',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'Slow' } },
                ],
              },
              {
                id: 'enter',
                title: 'A form that Enter submits to a missing page',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'fill', target: { label: 'Search' }, value: 'x' },
                  { action: 'press', key: 'Enter' },
                ],
              },
              {
                id: 'fine-links',
                title: 'A hash link, a missing image and a failing fetch do not fail a case',
                steps: [
                  { action: 'goto', url: '/links' },
                  { action: 'click', target: { role: 'link', name: 'More' } },
                  { action: 'expectUrl', includes: '#more' },
                  { action: 'click', target: { role: 'link', name: 'Dashboard' } },
                  { action: 'expectText', text: 'Signed in' },
                ],
              },
              {
                id: 'no-button',
                title: 'A button that does not exist',
                steps: [{ action: 'click', target: { text: 'Delete everything' } }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.state).toBe('finished');
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['login', 'passed'],
            ['missing', 'failed'],
            ['broken-link', 'failed'],
            ['redirect', 'failed'],
            ['slow', 'failed'],
            ['enter', 'failed'],
            ['fine-links', 'passed'],
            ['no-button', 'blocked'],
          ]);
          const reason = (id: string) => ledger.cases.find((c) => c.id === id)?.reason;
          expect(reason('missing')).toContain('HTTP 404');
          expect(reason('broken-link')).toBe(
            'Step 2 (click link "Broken"): The page it opened returned HTTP 404.',
          );
          for (const id of ['redirect', 'slow'])
            expect(reason(id)).toMatch(/^Step 2 \(click link .*HTTP 404\.$/);
          expect(reason('enter')).toBe(
            'Step 3 (press Enter): The page it opened returned HTTP 404.',
          );
          expect(reason('no-button')).toContain('No visible element matched text');

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          expect(yield* engine.status(jobId)).toEqual(ledger);
          for (const file of [
            'job.json',
            'ledger.json',
            ...ledger.cases.flatMap((c) => c.evidence),
          ])
            yield* fs.access(path.join(dir, file));
          // A screenshot at each step that acts on an element, and the named one.
          expect(ledger.cases[0]?.evidence).toEqual([
            'evidence/01/01-step1-fill.png',
            'evidence/01/02-step2-click.png',
            'evidence/01/03-step4-expecttext.png',
            'evidence/01/04-dashboard.png',
          ]);

          const loads = yield* engine.awaitRun(yield* engine.startRun({ version: 1, url }));
          expect(loads.cases.map((c) => c.status)).toEqual(['passed']);

          // Chromium with the iPhone's user agent, touch and viewport.
          const { width } = devices[MOBILE_DEVICE]!.viewport;
          const mobile = yield* engine.awaitRun(
            yield* engine.startRun({
              version: 1,
              url,
              device: 'mobile',
              cases: [
                {
                  id: 'iphone',
                  title: 'Looks like an iPhone',
                  steps: [
                    { action: 'goto', url: '/agent' },
                    { action: 'expectText', text: 'iPhone' },
                    { action: 'expectText', text: 'has-touch' },
                    { action: 'expectText', text: `width-${width}` },
                  ],
                },
              ],
            }),
          );
          expect(mobile.cases.map((c) => [c.status, c.reason])).toEqual([['passed', undefined]]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records one video of the session, with boxes, page state and shared cookies',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'login',
                title: 'Signing in',
                steps: [
                  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
                  { action: 'click', target: { role: 'button', name: 'Sign in' } },
                  { action: 'expectText', text: 'Signed in' },
                ],
              },
              {
                id: 'missing',
                title: 'A missing page',
                steps: [{ action: 'goto', url: '/missing' }],
              },
              {
                id: 'remember',
                title: 'Remember me',
                steps: [{ action: 'goto', url: '/remember' }],
              },
              // The cookie of the last case is still there: one session, shared storage.
              {
                id: 'who',
                title: 'Remembered',
                steps: [
                  { action: 'goto', url: '/who' },
                  { action: 'expectText', text: 'Hello Ada' },
                ],
              },
              {
                id: 'nav',
                title: 'Text kept apart',
                steps: [
                  { action: 'goto', url: '/nav' },
                  { action: 'screenshot', name: 'nav' },
                  { action: 'expectText', text: 'Not on the page' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          // A failed case does not stop the session.
          expect(ledger.cases.map((c) => c.status)).toEqual([
            'passed',
            'failed',
            'passed',
            'passed',
            'failed',
          ]);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);

          // One video for the whole session, whole and as long as the session.
          const [session] = ledger.sessions ?? [];
          expect(ledger.sessions).toHaveLength(1);
          expect(session).toMatchObject({ number: 1, video: 'video/session-1.webm' });
          expect(session?.videoProblem).toBeUndefined();
          const video = yield* fs.readFile(path.join(dir, 'video', 'session-1.webm'));
          expect(video.length).toBeGreaterThan(1000);
          const length = webmDurationMs(video)!;
          expect(length).toBe(session?.videoDurationMs);
          expect(length).toBeGreaterThan(session!.durationMs! - 2000);
          // Only the session's own video: none of other tabs or raw recorder files.
          expect(yield* fs.readDirectory(path.join(dir, 'video'))).toEqual(['session-1.webm']);

          // Cases follow each other in the video.
          const [login, missing] = ledger.cases;
          expect(missing!.startMs!).toBeGreaterThanOrEqual(login!.endMs!);
          expect(login!.steps!.map((s) => s.index)).toEqual([0, 1, 2, 3]);

          // The click's screenshot, taken before the click, has the button's box.
          const click = login!.shots!.find((shot) => shot.name === 'step2-click')!;
          expect(click).toMatchObject({
            kind: 'step',
            step: 2,
            fullPage: false,
            width: 1280,
            height: 800,
          });
          expect(click.target!.width).toBeGreaterThan(10);
          expect(click.target!.height).toBeGreaterThan(5);
          // And the page state saved with it names that button at that place.
          const page = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))(
            yield* fs.readFileString(path.join(dir, click.page!)),
          );
          const button = page.candidates.find((c) => c.role === 'button' && c.name === 'Sign in');
          expect(button?.box).toEqual(click.target);
          expect(
            page.candidates.some(
              (c) => c.role === 'heading' && c.text === 'Welcome to the fixture',
            ),
          ).toBe(true);

          // Page facts for the failed case: where it was and the HTTP error, no DOM.
          expect(missing!.facts).toMatchObject({
            url: `${url}missing`,
            httpErrors: [{ url: `${url}missing`, status: 404 }],
            text: 'Not found',
          });

          // Text in separate boxes is kept apart, in page facts and in saved page state alike;
          // text that runs on inline stays whole, and hidden text is left out.
          const nav = ledger.cases.find((c) => c.id === 'nav')!;
          expect(nav.facts?.text).toBe('Home Pricing Blog New Sign up Hello there again');
          const navShot = nav.shots!.find((shot) => shot.name === 'nav')!;
          const navPage = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))(
            yield* fs.readFileString(path.join(dir, navShot.page!)),
          );
          const textOf = (role: string) => navPage.candidates.find((c) => c.role === role)?.text;
          expect(textOf('navigation')).toBe('Home Pricing Blog');
          expect(textOf('paragraph')).toBe('Hello there again');
          expect(
            navPage.candidates.find((c) => c.role === 'link' && c.name === 'Blog'),
          ).toBeDefined();

          // Highlights are placed from the saved page state and drawn onto a copy.
          const saved = yield* engine.submitFindings(jobId, {
            headline: 'Sign-in works.',
            fixes: [],
            cases: [
              {
                id: 'login',
                highlights: [
                  { shot: click.id, target: { role: 'button', name: 'Sign in' }, mark: 'green' },
                  { shot: click.id, target: { text: 'Welcome' }, mark: 'red' },
                  { shot: click.id, target: { text: 'Not on the page' }, mark: 'red' },
                ],
              },
            ],
          });
          expect(saved.marks[click.id]?.map((m) => m.box !== undefined)).toEqual([
            true,
            true,
            false,
          ]);
          const findingsText = yield* fs.readFileString(path.join(dir, 'findings.json'));
          expect(saved.annotated).toEqual([
            path.join(dir, annotatedFile(click.id, findingsRevision(findingsText))),
          ]);
          const copy = yield* fs.readFile(saved.annotated[0]!);
          // A PNG as large as the screenshot.
          const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
          expect([view.getUint32(16), view.getUint32(20)]).toEqual([1280, 800]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'judges pages that answer late, new tabs and every frame, wherever they navigate',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const on = (id: string, page: string, steps: ReadonlyArray<Record<string, unknown>>) => ({
            id,
            title: id,
            steps: [{ action: 'goto', url: page }, ...steps] as never,
          });
          const click = (name: string, role = 'link') => ({
            action: 'click',
            target: { role, name },
          });
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              // The 404 comes after the click returned, and after expectText would give up; the
              // error page says "Not found".
              on('late', '/late', [
                click('Late', 'button'),
                { action: 'expectText', text: 'Not found' },
                { action: 'screenshot', name: 'after' },
              ]),
              on('broken-tab', '/tabs', [click('Broken tab')]),
              // Later steps act on the case's own page, not the new tab.
              on('fine-tab', '/tabs', [
                click('Dashboard tab'),
                { action: 'expectText', text: 'The tabs page' },
                { action: 'expectUrl', includes: '/tabs' },
              ]),
              // javascript: runs as the page's own script: no navigation, nothing refused.
              on('script-swap', '/swap', [
                click('Script swap'),
                { action: 'expectText', text: 'from script' },
              ]),
              // Chromium refuses a page's own top-level navigation to data:; the page stays.
              on('data-swap', '/swap', [
                click('Data swap'),
                { action: 'expectUrl', includes: '/swap' },
              ]),
              on('data-frame', '/frames', [
                click('Data frame', 'button'),
                { action: 'screenshot', name: 'after' },
              ]),
              // Chromium refuses a file: frame in an http page; the frame stays empty.
              on('file-frame', '/frames', [
                click('File frame', 'button'),
                { action: 'expectText', text: 'The frames page' },
              ]),
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['late', 'failed'],
            ['broken-tab', 'failed'],
            ['fine-tab', 'passed'],
            ['script-swap', 'passed'],
            ['data-swap', 'passed'],
            ['data-frame', 'blocked'],
            ['file-frame', 'passed'],
          ]);
          expect(byId['late']?.reason).toBe(
            'Step 2 (click button "Late"): The page it opened returned HTTP 404.',
          );
          expect(byId['late']?.evidence.some((file) => file.includes('after'))).toBe(false);
          expect(byId['broken-tab']?.reason).toBe(
            'Step 2 (click link "Broken tab"): The page it opened in a new tab or window returned HTTP 404.',
          );
          expect(byId['data-frame']).toMatchObject({
            step: 2,
            reason:
              'Step 2 (click button "Data frame"): A frame in the page went to a data: URL; only http and https pages are tested, so nothing from it was saved.',
            // Only the page before the click, when the frame was still on the web.
            evidence: ['evidence/06/01-step2-click.png'],
          });
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'blocks a case whose page never finishes loading, at the step that opened it',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const ledger = yield* engine.awaitRun(
            yield* engine.startRun({
              version: 1,
              url,
              cases: [
                {
                  id: 'hang',
                  title: 'A link to a page that never answers',
                  steps: [
                    { action: 'goto', url: '/late' },
                    { action: 'click', target: { role: 'link', name: 'Hang' } },
                    { action: 'expectText', text: 'Late' },
                  ],
                },
              ],
            }),
          );
          expect(ledger.cases.map((c) => [c.status, c.step, c.reason])).toEqual([
            [
              'blocked',
              2,
              'Step 2 (click link "Hang"): The page it opened did not finish loading within 15 s.',
            ],
          ]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'judges every page load of every tab, whenever it starts, and never blames a failed click on one',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const on = (id: string, page: string, steps: ReadonlyArray<Record<string, unknown>>) => ({
            id,
            title: id,
            steps: [{ action: 'goto', url: page }, ...steps] as never,
          });
          const ledger = yield* engine.awaitRun(
            yield* engine.startRun({
              version: 1,
              url,
              cases: [
                on('disabled', '/disabled', [
                  { action: 'click', target: { role: 'button', name: 'Go' } },
                ]),
                on('popup-late', '/popup-late', [
                  { action: 'click', target: { role: 'button', name: 'Open' } },
                  { action: 'expectText', text: 'Ready' },
                ]),
                on('unsafe-port', '/popup-dead', [
                  { action: 'click', target: { role: 'button', name: 'Unsafe port' } },
                ]),
                on('closed-port', '/popup-dead', [
                  { action: 'click', target: { role: 'link', name: 'Closed port' } },
                ]),
                on('download', '/download', [
                  { action: 'click', target: { role: 'link', name: 'Get the file' } },
                  { action: 'expectText', text: 'The downloads page' },
                ]),
              ],
            }),
          );
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            [
              'disabled',
              'blocked',
              'Step 2 (click button "Go"): The element was found but could not be clicked within 5 s.',
            ],
            [
              'popup-late',
              'failed',
              'Step 3 (expectText "Ready"): A page load in a new tab or window that started during this step returned HTTP 404.',
            ],
            [
              'unsafe-port',
              'blocked',
              'Step 2 (click button "Unsafe port"): The page it opened in a new tab or window could not be loaded: net::ERR_UNSAFE_PORT.',
            ],
            [
              'closed-port',
              'blocked',
              'Step 2 (click link "Closed port"): The page it opened in a new tab or window could not be loaded: net::ERR_CONNECTION_REFUSED.',
            ],
            ['download', 'passed', undefined],
          ]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'scrolls to the element a step acts on before its screenshot, and says when it is off it',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}tall`,
            cases: [
              {
                id: 'below',
                title: 'Saving below the fold',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Save below' } },
                  { action: 'expectText', text: 'Saved below' },
                ],
              },
              {
                id: 'reach',
                title: 'Out of reach',
                steps: [{ action: 'click', target: { role: 'button', name: 'Out of reach' } }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('passed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'step1-click')!;
          // On the image: the viewport was scrolled to the button before the screenshot.
          expect(shot.fullPage).toBe(false);
          expect(shot.target).toBeDefined();
          expect(shot.targetProblem).toBeUndefined();
          expect(shot.target!.y).toBeGreaterThanOrEqual(0);
          expect(shot.target!.y + shot.target!.height).toBeLessThanOrEqual(shot.height);
          // Measured before the image was taken, on the same clock.
          expect(shot.targetAtMs).toBeDefined();
          expect(shot.targetAtMs!).toBeLessThanOrEqual(shot.atMs!);

          const unreachable = ledger.cases[1]!.shots!.find((s) => s.name === 'step1-click')!;
          expect(unreachable.target).toBeUndefined();
          expect(unreachable.targetProblem).toBe('the element was outside this screenshot');
          expect(unreachable).not.toHaveProperty('targetAtMs');
          const { path } = yield* engine.writeReport(jobId);
          const html = yield* FileSystem.FileSystem.use((fs) => fs.readFileString(path));
          expect(html).toContain(
            'Step 1 acted on an element not drawn here <span class="note">(code; not drawn: the element was outside this screenshot)</span>',
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records in the page state when it saved fewer elements than the page had',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const capture = (max: number, height = 720) =>
          Effect.tryPromise(async () => {
            const page = await browser.newPage();
            await page.goto(`${url}many`);
            const state = await page.evaluate(captureState, {
              fullPage: false,
              max,
              textMax: 200,
              urlMax: 300,
              attrsMax: 12,
              attrValueMax: 120,
              nodesMax: 800,
            });
            await page.close();
            return Schema.decodeUnknownSync(ShotPage)({
              version: 1,
              url: `${url}many`,
              width: 1280,
              height,
              scale: state.scale,
              candidates: state.candidates,
              ...(state.truncated !== undefined ? { truncated: state.truncated } : {}),
            });
          });
        // Only the first few elements are kept: the second "Save" button is not.
        const cut = yield* capture(3);
        expect(cut.candidates).toHaveLength(3);
        expect(cut.truncated).toMatchObject({ found: 24, complete: true });
        expect(cut.truncated?.unsaved[candidateKey.roleName('button', 'Save')]).toBe(1);
        expect(resolveTarget({ role: 'button', name: 'Save' }, cut)).toMatchObject({
          _tag: 'ambiguous',
          reason: expect.stringContaining('1 more element that was not saved matches too'),
        });
        expect(resolveTarget({ role: 'button', name: 'Unique' }, cut)).toMatchObject({
          _tag: 'found',
        });
        // Everything kept: nothing to record. The second button is below the viewport, so on a
        // screenshot of it, the one on the image is the element.
        const whole = yield* capture(400);
        expect(whole.truncated).toBeUndefined();
        expect(resolveTarget({ role: 'button', name: 'Save' }, whole)).toMatchObject({
          _tag: 'found',
          ignored: '1 more match outside this screenshot was ignored',
        });
        // On an image tall enough to hold both, the two are told apart as before.
        const tall = yield* capture(400, 2_000);
        expect(resolveTarget({ role: 'button', name: 'Save' }, tall)).toMatchObject({
          _tag: 'ambiguous',
          reason: '2 elements match on this screenshot; name it more precisely',
        });
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'never covers a marked line of text, on a phone or a desktop, nor the button above it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const { dir, sidecar } = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'signup',
                title: 'Signing up',
                steps: [
                  { action: 'goto', url: '/signup-error' },
                  { action: 'expectText', text: 'Welcome' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('failed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.kind === 'failure')!;
          yield* engine.submitFindings(jobId, {
            headline: 'Signing up fails with an error.',
            fixes: [],
            cases: [
              {
                id: 'signup',
                highlights: [
                  {
                    shot: shot.id,
                    target: { text: 'Please enter a valid email address.' },
                    mark: 'red',
                  },
                ],
              },
            ],
          });
          yield* engine.writeReport(jobId);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          return { dir, sidecar: path.join(dir, shot.page!) };
        }).pipe(Effect.provide(engine));
        const page = Schema.decodeUnknownSync(Schema.fromJsonString(ShotPage))(
          yield* fs.readFileString(sidecar),
        );
        const button = page.candidates.find((c) => c.role === 'button')!.box;

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        type Rect = { x: number; y: number; width: number; height: number };
        const overlaps = (a: Rect, b: Rect) =>
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height;
        const look = (width: number, deviceScaleFactor: number) =>
          Effect.tryPromise(async () => {
            const context = await browser.newContext({
              viewport: { width, height: 900 },
              deviceScaleFactor,
            });
            const tab = await context.newPage();
            await tab.goto(`file://${path.join(dir, 'report.html')}`);
            await tab.evaluate(
              `document.querySelectorAll('img').forEach((img) => (img.loading = 'eager'))`,
            );
            await tab.waitForFunction(
              `[...document.querySelectorAll('img')].every((img) => img.complete)`,
            );
            const figure = tab.locator('figure.shot.prominent');
            const frame = figure.locator('.frame:visible');
            await frame.scrollIntoViewIfNeeded();
            const box = (await frame.locator('.mk-red').boundingBox())!;
            const badge = (await frame.locator('.mk-red .mk-n').boundingBox())!;
            const image = (await frame.locator('img').boundingBox())!;
            // The button where the screenshot is drawn: image pixels to CSS pixels.
            const scale = image.width / page.width;
            const shownButton = {
              x: image.x + button.x * scale,
              y: image.y + button.y * scale,
              width: button.width * scale,
              height: button.height * scale,
            };
            // The marked line, less a pixel of edge for smoothing: the same with marks or without.
            const inside = {
              x: Math.ceil(box.x) + 1,
              y: Math.ceil(box.y) + 1,
              width: Math.floor(box.x + box.width) - Math.ceil(box.x) - 2,
              height: Math.floor(box.y + box.height) - Math.ceil(box.y) - 2,
            };
            const marked = await tab.screenshot({ clip: inside });
            await figure.locator('.mk-switch').click();
            await tab.waitForTimeout(100);
            const bare = await tab.screenshot({ clip: inside });
            await context.close();
            return { box, badge, shownButton, same: marked.equals(bare) };
          });

        const phone = yield* look(390, 2);
        // Zoomed in: the line is readable, and nothing is drawn over it.
        expect(phone.box.height).toBeGreaterThanOrEqual(16);
        expect(phone.same).toBe(true);
        expect(overlaps(phone.badge, phone.box)).toBe(false);
        expect(overlaps(phone.badge, phone.shownButton)).toBe(false);

        const desktop = yield* look(1100, 1);
        expect(desktop.box.height).toBeGreaterThanOrEqual(14);
        expect(desktop.same).toBe(true);
        expect(overlaps(desktop.badge, desktop.box)).toBe(false);
        expect(overlaps(desktop.badge, desktop.shownButton)).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'zooms a phone-width figure in on a full-width line around its text, centred or at the right',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const aligns = ['center', 'right'] as const;
        const { dir, sidecars } = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: aligns.map((align) => ({
              id: align,
              title: `An error at the ${align}`,
              steps: [
                { action: 'goto' as const, url: `/error-${align}` },
                { action: 'expectText' as const, text: 'Welcome' },
              ],
            })),
          });
          const ledger = yield* engine.awaitRun(jobId);
          const shots = ledger.cases.map((c) => c.shots!.find((s) => s.kind === 'failure')!);
          yield* engine.submitFindings(jobId, {
            headline: 'Signing up fails with an error.',
            fixes: [],
            cases: aligns.map((align, i) => ({
              id: align,
              highlights: [
                { shot: shots[i]!.id, target: { role: 'status' }, mark: 'red' as const },
              ],
            })),
          });
          yield* engine.writeReport(jobId);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          return { dir, sidecars: shots.map((shot) => path.join(dir, shot.page!)) };
        }).pipe(Effect.provide(engine));
        const texts = yield* Effect.forEach(sidecars, (sidecar) =>
          fs.readFileString(sidecar).pipe(
            Effect.map((json) => {
              const page = Schema.decodeUnknownSync(Schema.fromJsonString(ShotPage))(json);
              const status = page.candidates.find((c) => c.role === 'status')!;
              return { page, box: status.box, content: status.content! };
            }),
          ),
        );
        // The line goes across the page; its text was saved where the page put it.
        const [centre, right] = texts;
        for (const { page, box, content } of texts) {
          expect(box.width).toBeGreaterThan(page.width * 0.9);
          expect(content.width).toBeLessThan(box.width / 3);
        }
        expect(centre!.content.x + centre!.content.width / 2).toBeCloseTo(
          centre!.box.x + centre!.box.width / 2,
          -1,
        );
        expect(right!.content.x + right!.content.width).toBeCloseTo(
          right!.box.x + right!.box.width,
          -1,
        );

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const shown = yield* Effect.tryPromise(async () => {
          const context = await browser.newContext({
            viewport: { width: 390, height: 900 },
            deviceScaleFactor: 2,
          });
          const tab = await context.newPage();
          await tab.goto(`file://${path.join(dir, 'report.html')}`);
          const figures = await Promise.all(
            aligns.map(async (align) => {
              const frame = tab.locator(`#case-${align} figure.shot.prominent .frame:visible`);
              await frame.scrollIntoViewIfNeeded();
              return {
                narrow: (await frame.getAttribute('class'))!.includes('v-narrow'),
                frame: (await frame.boundingBox())!,
                image: (await frame.locator('img').boundingBox())!,
                mark: (await frame.locator('.mk-red').boundingBox())!,
              };
            }),
          );
          await context.close();
          return figures;
        });
        shown.forEach(({ narrow, frame, image, mark }, i) => {
          const { page, content } = texts[i]!;
          expect(narrow).toBe(true);
          // Zoomed in to read, and the marked text is in the frame, not cut off by its edges.
          expect(mark.height).toBeGreaterThanOrEqual(16);
          const scale = image.width / page.width;
          const [left, end] = [
            image.x + content.x * scale,
            image.x + (content.x + content.width) * scale,
          ];
          expect(left).toBeGreaterThanOrEqual(frame.x);
          expect(end).toBeLessThanOrEqual(frame.x + frame.width);
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'says in words when screenshots and the video cannot load, and hides the boxes over them',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const dir = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'login',
                title: 'Signing in',
                steps: [
                  { action: 'fill', target: { label: 'Email' }, value: 'a@b.co' },
                  { action: 'screenshot', name: 'filled' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'filled')!;
          yield* engine.submitFindings(jobId, {
            headline: 'Sign-in form works.',
            fixes: [],
            cases: [
              {
                id: 'login',
                highlights: [
                  { shot: shot.id, target: { text: 'Email' }, mark: 'red' },
                  { shot: shot.id, target: { label: 'Email' }, mark: 'green' },
                ],
              },
            ],
          });
          return path.join(root, '.screw-bugs', 'runs', jobId);
        }).pipe(Effect.provide(engine));
        // The same page with nothing beside it, as in a viewer that shows only the HTML.
        const bare = path.join(root, 'bare');
        yield* fs.makeDirectory(bare);
        yield* fs.copyFile(path.join(dir, 'report.html'), path.join(bare, 'report.html'));

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const look = (file: string) =>
          Effect.tryPromise(async () => {
            const page = await browser.newPage();
            await page.goto(`file://${file}`);
            // Every image now, not when scrolled to. (Page code as text: the project has no DOM types.)
            await page.evaluate(
              `document.querySelectorAll('img').forEach((img) => (img.loading = 'eager'))`,
            );
            await page.waitForLoadState('load');
            await page.waitForFunction(
              `[...document.querySelectorAll('img')].every((img) => img.complete)`,
            );
            await page.waitForTimeout(300);
            const visible = async (selector: string) => {
              const all = await page.locator(selector).all();
              const shown = await Promise.all(all.map((l) => l.isVisible()));
              return { all: all.length, shown: shown.filter(Boolean).length };
            };
            const result = {
              shots: await page.locator('figure.shot').count(),
              broken: await page.locator('figure.shot.broken, figure.crop.broken').count(),
              boxes: await visible('.mk'),
              images: await visible('figure img'),
              // A figure can have a frame for wide and one for narrow widths; its width shows one.
              frames: await visible('figure .frame'),
              withImages: await page.locator('figure:has(img)').count(),
              // The messages a reader sees: shown, and not under an image that loaded.
              messages: await page.evaluate<ReadonlyArray<string>>(
                `[...document.querySelectorAll('.unloaded')].flatMap((el) => {
                  el.scrollIntoView({ block: 'center' });
                  const box = el.getBoundingClientRect();
                  if (box.width === 0) return [];
                  const top = document.elementFromPoint(box.x + box.width / 2, box.y + 4);
                  return top && el.contains(top) ? [el.textContent.replace(/\\s+/g, ' ').trim()] : [];
                })`,
              ),
              hiddenFromReaders: await page
                .locator('.frame > .unloaded[aria-hidden="true"]')
                .count(),
              video: await visible('video'),
              playerBroken: await page.locator('figure.player.broken').count(),
            };
            // Players load nothing until played; then a video that cannot load says so.
            await page.locator('figure.player .play').click();
            await page
              .locator('figure.player.broken, figure.player.started video[src]')
              .first()
              .waitFor({ timeout: 5_000 });
            await page.waitForTimeout(500);
            const played = {
              playerBroken: await page.locator('figure.player.broken').count(),
              videoMessage: await page.locator('figure.player .unloaded').isVisible(),
              videoText: (await page.locator('figure.player .unloaded').textContent())
                ?.replace(/\s+/g, ' ')
                .trim(),
              time: await page.evaluate<number>(`document.querySelector('video').currentTime`),
            };
            await page.close();
            return { ...result, played };
          });

        const whole = yield* look(path.join(dir, 'report.html'));
        expect(whole.shots).toBeGreaterThan(0);
        expect(whole.broken).toBe(0);
        expect(whole.messages).toEqual([]);
        expect(whole.boxes.shown).toBeGreaterThan(0);
        expect(whole.images.shown).toBe(whole.frames.shown);
        expect(whole.frames.shown).toBe(whole.withImages);
        expect(whole.video).toEqual({ all: 1, shown: 1 });
        expect(whole.playerBroken).toBe(0);
        // Played from where its case starts, in place.
        expect(whole.played.playerBroken).toBe(0);
        expect(whole.played.videoMessage).toBe(false);
        expect(whole.played.time).toBeGreaterThan(0);

        const alone = yield* look(path.join(bare, 'report.html'));
        expect(alone.broken).toBe(alone.withImages);
        expect(alone.images.shown).toBe(0);
        expect(alone.boxes).toMatchObject({ shown: 0 });
        expect(alone.boxes.all).toBeGreaterThan(0);
        expect(alone.hiddenFromReaders).toBe(0);
        // A video that was never played is not called broken: it was never asked for.
        expect(alone.video.shown).toBe(1);
        expect(alone.playerBroken).toBe(0);
        expect(alone.messages).toContain(
          "Screenshot didn't load: evidence/01/02-filled.png. Open this report from its run folder in a browser.",
        );
        expect(alone.messages).toHaveLength(alone.frames.shown);
        // Played, it says it cannot load.
        expect(alone.played.playerBroken).toBe(1);
        expect(alone.played.videoMessage).toBe(true);
        expect(alone.played.videoText).toBe(
          "Video didn't load: video/session-1.webm. Open this report from its run folder in a browser, or open the file directly.",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'loads every screenshot from a static server without range requests, whatever the players do',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        // More cases than a browser opens connections to one server: a player for each.
        const dir = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}dashboard`,
            cases: Array.from({ length: 7 }, (_, i) => ({
              id: `case-${i + 1}`,
              title: `Case ${i + 1}`,
              steps: [{ action: 'screenshot' as const, name: 'page' }],
            })),
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => c.status)).toEqual(Array(7).fill('passed'));
          expect(ledger.sessions?.[0]?.video).toBe('video/session-1.webm');
          return path.join(root, '.screw-bugs', 'runs', jobId);
        }).pipe(Effect.provide(engine));
        const files = new Map<string, Uint8Array>();
        for (const file of yield* fs.readDirectory(dir, { recursive: true }))
          if ((yield* fs.stat(path.join(dir, file))).type === 'File')
            files.set(file, yield* fs.readFile(path.join(dir, file)));

        // Boundary: Node's HTTP server is callbacks. A static server that ignores range requests,
        // on a slow link: a video is sent whole, and never finishes. It serves at most 6
        // requests at once, as a browser opens at most 6 connections to one server; the rest wait.
        const stats = { videoRequests: 0, openVideos: 0 };
        const server = yield* Effect.acquireRelease(
          Effect.callback<Server>((resume) => {
            let open = 0;
            const waiting: Array<() => void> = [];
            const types: Record<string, string> = {
              html: 'text/html',
              png: 'image/png',
              json: 'application/json',
            };
            const server = createServer((request, response) => {
              const start = () => {
                open++;
                response.on('close', () => {
                  open--;
                  waiting.shift()?.();
                });
                const file = decodeURIComponent(
                  new URL(request.url ?? '/', 'http://x').pathname,
                ).slice(1);
                const body = files.get(file);
                if (body === undefined) {
                  response.writeHead(404);
                  return response.end();
                }
                if (file.endsWith('.webm')) {
                  stats.videoRequests++;
                  stats.openVideos++;
                  response.on('close', () => stats.openVideos--);
                  response.writeHead(200, {
                    'content-type': 'video/webm',
                    'content-length': body.length,
                  });
                  // Half of it: a short run's video is small enough to be sent whole at once.
                  response.write(body.subarray(0, Math.floor(body.length / 2)));
                  return;
                }
                response.writeHead(200, {
                  'content-type': types[file.split('.').at(-1) ?? ''] ?? 'text/plain',
                  'content-length': body.length,
                });
                response.end(body);
              };
              if (open < 6) start();
              else waiting.push(start);
            });
            server.listen(0, '127.0.0.1', () => resume(Effect.succeed(server)));
          }),
          (server) =>
            Effect.callback<void>((resume) => {
              server.closeAllConnections();
              server.close(() => resume(Effect.void));
            }),
        );
        const report = `http://127.0.0.1:${(server.address() as AddressInfo).port}/report.html`;

        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // (Page code as text: the project has no DOM types.)
        const images = `[...document.querySelectorAll('figure img')]`;
        const loaded = `${images}.filter((img) => img.complete && img.naturalWidth > 0).length`;
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage();
          await page.goto(report);
          await page.evaluate(`${images}.forEach((img) => (img.loading = 'eager'))`);
          const total = await page.evaluate<number>(`${images}.length`);
          await page
            .waitForFunction(`${loaded} === ${total}`, undefined, { timeout: 10_000 })
            .catch(() => undefined);
          const first = { total, loaded: await page.evaluate<number>(loaded) };
          const requestedBeforePlay = stats.videoRequests;
          // Every player played in turn: each starts loading the whole video, and holds it.
          for (const play of await page.locator('figure.player .play').all()) {
            await play.click();
            await page.waitForTimeout(300);
          }
          await page.waitForTimeout(500);
          const afterPlays = { requested: stats.videoRequests, open: stats.openVideos };
          // A screenshot asked for now still loads.
          const again = await page.evaluate<boolean>(
            `new Promise((resolve) => {
              const img = new Image();
              img.onload = () => resolve(true);
              img.onerror = () => resolve(false);
              setTimeout(() => resolve(false), 5000);
              img.src = document.querySelector('figure img').getAttribute('src') + '?again';
            })`,
          );
          const broken = await page.locator('figure.broken').count();
          await page.close();
          return { first, requestedBeforePlay, afterPlays, again, broken };
        });
        expect(result.first.total).toBeGreaterThanOrEqual(7);
        expect(result.first.loaded).toBe(result.first.total);
        // No player asks for the video until it is played.
        expect(result.requestedBeforePlay).toBe(0);
        // Played, one at a time: the others let go of the file.
        expect(result.afterPlays.requested).toBeGreaterThanOrEqual(7);
        expect(result.afterPlays.open).toBeLessThanOrEqual(1);
        expect(result.again).toBe(true);
        expect(result.broken).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  );

  it.live(
    'scrolls through a page before a full-page screenshot, and records what was not visible',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const { sidecar, html } = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}reveal`,
            cases: [
              {
                id: 'reveal',
                title: 'The whole landing page',
                steps: [{ action: 'screenshot', name: 'whole' }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('passed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'whole')!;
          expect(shot.fullPage).toBe(true);
          yield* engine.submitFindings(jobId, {
            headline: 'The landing page shows its sections.',
            fixes: [],
            cases: [
              {
                id: 'reveal',
                highlights: [
                  { shot: shot.id, target: { text: 'Join 1200+ UXers' }, mark: 'green' },
                  { shot: shot.id, target: { text: 'Never shown' }, mark: 'red' },
                ],
              },
            ],
          });
          const { path: report } = yield* engine.writeReport(jobId);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          return {
            sidecar: path.join(dir, shot.page!),
            html: yield* fs.readFileString(report),
          };
        }).pipe(Effect.provide(engine));
        const page = Schema.decodeUnknownSync(Schema.fromJsonString(ShotPage))(
          yield* fs.readFileString(sidecar),
        );
        const byText = (start: string) => page.candidates.find((c) => c.text?.startsWith(start));
        // Scrolled to, the section faded in and its lazy image loaded, so the counter counted.
        expect(byText('Join')?.text).toBe('Join 1200+ UXers');
        expect(byText('Join')).not.toHaveProperty('visible');
        expect(byText('Make your portfolio')).not.toHaveProperty('visible');
        // There, but not seen: transparent, or cut away by its box.
        expect(byText('Never shown')?.visible).toBe(false);
        expect(byText('Clipped away')?.visible).toBe(false);
        expect(html).toMatch(/class="mk mk-green/);
        expect(html).toContain(
          'not drawn: the element was not visible when the screenshot was taken',
        );

        // Bounded, and back where the page was.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const scrolled = yield* Effect.tryPromise(async () => {
          const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await tab.goto(`${url}reveal`);
          await tab.evaluate(`window.scrollTo(0, 300)`);
          const started = Date.now();
          await tab.evaluate(revealPage, REVEAL);
          const took = Date.now() - started;
          const at = await tab.evaluate<number>(`window.scrollY`);
          const shown = await tab.evaluate<boolean>(
            `document.getElementById('join').classList.contains('in')`,
          );
          await tab.close();
          return { took, at, shown };
        });
        expect(scrolled.at).toBe(300);
        expect(scrolled.shown).toBe(true);
        expect(scrolled.took).toBeLessThan(REVEAL.budgetMs + 500);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'leaves out a copy below a viewport screenshot when the element is on it, and says so',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const html = yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}twice`,
            cases: [
              {
                id: 'generate',
                title: 'Generating',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Generate' } },
                  { action: 'expectText', text: 'Generating' },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases[0]?.status).toBe('passed');
          const shot = ledger.cases[0]!.shots!.find((s) => s.kind === 'step')!;
          expect(shot.fullPage).toBe(false);
          yield* engine.submitFindings(jobId, {
            headline: 'Generating starts.',
            fixes: [],
            cases: [
              {
                id: 'generate',
                highlights: [
                  { shot: shot.id, target: { role: 'button', name: 'Generate' }, mark: 'green' },
                ],
              },
            ],
          });
          const { path } = yield* engine.writeReport(jobId);
          return yield* fs.readFileString(path);
        }).pipe(Effect.provide(engine));
        expect(html).toMatch(/class="mk mk-green/);
        expect(html).toContain(
          '(button &quot;Generate&quot;; 1 more match outside this screenshot was ignored)',
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'acts and looks inside same- and cross-origin frames, waits for states, and scrolls',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // A text file named .pdf, sent on purpose: only its type check is skipped.
        yield* fs.makeDirectory(path.join(root, 'fixtures'));
        yield* fs.writeFileString(path.join(root, 'fixtures', 'fake.pdf'), 'Not a PDF at all.');
        const preview = { css: 'iframe.preview' };
        const remoteFrame = { css: 'iframe.remote' };
        const spec = {
          version: 1,
          url,
          cases: [
            {
              id: 'frames',
              title: 'Clicks and text inside frames',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'click', target: { frame: preview, role: 'button', name: 'Contact' } },
                { action: 'expectText', text: 'Message sent', frame: preview },
                { action: 'click', target: { frame: remoteFrame, text: 'Remote button' } },
                { action: 'expectText', text: 'Remote clicked', frame: remoteFrame },
                { action: 'screenshot', name: 'framed' },
              ],
            },
            {
              id: 'not-in-page',
              title: 'Text in a frame is not on the page itself',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'expectText', text: "Hi, I'm Nadia", timeoutMs: 1_000 },
              ],
            },
            {
              id: 'restyle',
              title: 'A template switch restyles the preview',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'click', target: { role: 'button', name: 'Template B' } },
                { action: 'waitFor', target: { css: '.preview--restyling' }, state: 'attached' },
                {
                  action: 'waitFor',
                  target: { css: 'iframe.preview--restyling' },
                  state: 'detached',
                },
                { action: 'expectText', text: '(template B)', frame: preview },
              ],
            },
            {
              id: 'restyle-slow',
              title: 'A wait too short for the restyle',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'click', target: { role: 'button', name: 'Template B' } },
                {
                  action: 'waitFor',
                  target: { css: 'iframe.preview--restyling' },
                  state: 'detached',
                  timeoutMs: 300,
                },
              ],
            },
            {
              id: 'scroll',
              title: 'Content below the first screen, in the preview and the page',
              steps: [
                { action: 'goto', url: '/editor' },
                { action: 'expectText', text: "Hi, I'm Nadia", frame: preview },
                { action: 'scroll', frame: preview, to: 'bottom' },
                { action: 'scroll', target: { frame: preview, text: "Hi, I'm Nadia" } },
                { action: 'scroll', frame: preview, by: 1_000 },
                { action: 'scroll', to: 'bottom' },
                { action: 'scroll', by: -5_000 },
                { action: 'scroll', target: { frame: preview, text: 'Nowhere' }, timeoutMs: 500 },
              ],
            },
            {
              id: 'mismatch',
              title: 'A text file named .pdf is sent on purpose',
              steps: [
                { action: 'goto', url: '/upload-label' },
                {
                  action: 'upload',
                  target: { label: 'Upload résumé' },
                  files: [{ path: 'fixtures/fake.pdf', allowMismatch: true }],
                },
                { action: 'expectText', text: 'Got fake.pdf (17 bytes)' },
              ],
            },
          ],
        } as const;
        const { sources, needed } = yield* checkUploads(root, spec);
        expect(needed).toEqual([]);
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun(spec, { uploads: sources });
          const ledger = yield* engine.awaitRun(jobId);
          const byId = Object.fromEntries(ledger.cases.map((c) => [c.id, c]));
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            ['frames', 'passed', undefined],
            [
              'not-in-page',
              'failed',
              'Step 2 (expectText "Hi, I\'m Nadia"): Not found within 1 s; it is in an iframe: add "frame":{"css":"iframe[title=\'Preview\']"}.',
            ],
            ['restyle', 'passed', undefined],
            [
              'restyle-slow',
              'failed',
              'Step 3 (waitFor css "iframe.preview--restyling" to be detached): An element matching css "iframe.preview--restyling" was still in the page after 0.3 s.',
            ],
            [
              'scroll',
              'blocked',
              'Step 8 (scroll to text "Nowhere" in iframe css "iframe.preview"): No visible element matched text "Nowhere" in iframe css "iframe.preview" within 0.5 s.',
            ],
            ['mismatch', 'passed', undefined],
          ]);

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const shotsOf = (entry: CaseEntry | undefined) =>
            Effect.forEach(entry?.shots ?? [], (shot) =>
              fs.readFileString(path.join(dir, shot.page!)).pipe(
                Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))),
                Effect.map((page) => ({ shot, page })),
              ),
            );
          const find = (page: ShotPage, target: Target) => resolveHighlight(target, page);

          // The full-page screenshot: both frames, with elements in each at their place on it.
          const framed = (yield* shotsOf(byId['frames'])).find((s) => s.shot.name === 'framed')!;
          const scale = framed.page.scale;
          const at = (x: number, y: number, width: number, height: number) => ({
            x: x * scale,
            y: y * scale,
            width: width * scale,
            height: height * scale,
          });
          expect(framed.page.frames?.map((f) => [f.tag, f.classes, f.parent, f.box])).toEqual([
            ['iframe', ['preview'], undefined, at(110, 160, 600, 300)],
            ['iframe', ['remote'], undefined, at(800, 150, 400, 200)],
          ]);
          expect(framed.page.frames?.[0]?.name).toBe('Preview');
          expect(framed.page.frames?.[1]?.url).toBe(`${remoteOrigin}/remote`);
          const heading = find(framed.page, { frame: preview, role: 'heading', name: 'Nadia' });
          expect(heading).toMatchObject({ _tag: 'found', box: { x: 110 * scale, y: 160 * scale } });
          expect(heading._tag === 'found' && heading.box.height).toBeCloseTo(40 * scale, 0);
          const remoteButton = find(framed.page, {
            frame: remoteFrame,
            role: 'button',
            name: 'Remote button',
          });
          expect(remoteButton._tag).toBe('found');
          if (remoteButton._tag === 'found') {
            expect(remoteButton.box.x).toBeGreaterThanOrEqual(800 * scale);
            expect(remoteButton.box.y).toBeGreaterThan(150 * scale);
            expect(remoteButton.box.y + remoteButton.box.height).toBeLessThanOrEqual(350 * scale);
          }
          // The preview's own heading is not the page's.
          expect(find(framed.page, { role: 'heading', name: 'Nadia' })).toMatchObject({
            _tag: 'missing',
            reason: expect.stringContaining('it is inside a frame'),
          });
          // Below the preview's first screen: in its document, but not where it shows.
          expect(find(framed.page, { frame: preview, text: 'Deep in the preview' })).toMatchObject({
            _tag: 'missing',
            reason: expect.stringContaining('outside the part of its frame'),
          });
          // The step screenshots show the element in the frame the step acted on.
          const steps = yield* shotsOf(byId['frames']);
          const click = steps.find((s) => s.shot.name === 'step2-click')!;
          expect(click.shot.target).toMatchObject({ x: expect.any(Number) });
          expect(click.shot.target!.x).toBeGreaterThanOrEqual(110 * scale);
          expect(click.shot.target!.y).toBeGreaterThanOrEqual(160 * scale);
          // Page facts give the start of each visible frame's text.
          expect(byId['frames']?.facts?.frames?.map((f) => f.text?.slice(0, 13))).toEqual([
            "Hi, I'm Nadia",
            'Remote frame ',
          ]);

          // After the restyle: the preview's new heading, after waiting for the class to go.
          const restyled = yield* shotsOf(byId['restyle']);
          expect(restyled.map((s) => s.shot.name)).toEqual([
            'step2-click',
            'step3-waitFor',
            'step4-waitFor',
            'step5-expectText',
          ]);
          expect(
            find(restyled.at(-1)!.page, { frame: preview, text: "Hi, I'm Nadia (template B)" }),
          ).toMatchObject({ _tag: 'found' });

          // Scrolling the preview to its bottom brings its deep content where it shows; scrolling
          // the page to its bottom, the page's.
          const scrolled = yield* shotsOf(byId['scroll']);
          const named = (name: string) => scrolled.find((s) => s.shot.name === name)!.page;
          const deep = { frame: preview, text: 'Deep in the preview' };
          expect(find(named('step2-expectText'), deep)._tag).toBe('missing');
          expect(find(named('step3-scroll'), deep)).toMatchObject({ _tag: 'found' });
          expect(find(named('step4-scroll'), deep)._tag).toBe('missing');
          expect(find(named('step5-scroll'), deep)).toMatchObject({ _tag: 'found' });
          expect(find(named('step5-scroll'), { text: 'Page bottom' })._tag).toBe('missing');
          expect(find(named('step6-scroll'), { text: 'Page bottom' })).toMatchObject({
            _tag: 'found',
          });
          // Scrolled past it: the preview is off the top of this view, so it has no frame here.
          expect(named('step6-scroll').frames).toBeUndefined();
          expect(find(named('step7-scroll'), deep)).toMatchObject({ _tag: 'found' });
          expect(
            scrolled.filter((s) => s.shot.kind === 'step').every((s) => !s.shot.fullPage),
          ).toBe(true);

          // The file was sent although its content is not a PDF; the report says why it could be.
          expect(byId['mismatch']?.steps?.find((s) => s.index === 2)?.files).toEqual([
            { name: 'fake.pdf', size: 17 },
          ]);
          const report = yield* fs.readFileString(path.join(dir, 'report.html'));
          expect(report).toContain('type check skipped on purpose');
          expect(report).toContain(
            'Wait for the element matching <code>iframe.preview--restyling</code> to be gone from the page',
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
  it.live(
    'says which frame holds text or an element a step did not find, or that none does',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const contact = { css: '#contact' };
        const at = (id: string, ...steps: ReadonlyArray<Record<string, unknown>>) => ({
          id,
          title: id,
          steps: [{ action: 'goto', url: '/hints' }, ...steps],
        });
        const quick = { timeoutMs: 500 };
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              at('text', { action: 'expectText', text: 'Get in touch', ...quick }),
              at('click', { action: 'click', target: { text: 'Send' }, ...quick }),
              at('nested', { action: 'expectText', text: 'Deep text', ...quick }),
              at('wait', { action: 'waitFor', target: { text: 'Deep text' }, ...quick }),
              at('three', { action: 'expectText', text: 'Hey', timeoutMs: 1_000 }),
              at('in-page', { action: 'expectText', text: 'Page text', frame: contact, ...quick }),
              at('other', {
                action: 'click',
                target: { frame: contact, text: 'Promo text' },
                ...quick,
              }),
              at('nowhere', { action: 'expectText', text: 'Nowhere at all', ...quick }),
              at('hidden', { action: 'expectText', text: 'Hidden frame text', ...quick }),
              at(
                'passes',
                { action: 'expectText', text: 'Get in touch', frame: contact },
                {
                  action: 'click',
                  target: { frame: [{ css: '.shell' }, { css: 'iframe' }], text: 'Deep text' },
                },
              ),
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          const reasons = Object.fromEntries(ledger.cases.map((c) => [c.id, c.reason]));
          expect(reasons).toEqual({
            text: 'Step 2 (expectText "Get in touch"): The text "Get in touch" did not appear within 0.5 s; it is in an iframe: add "frame":{"css":"#contact"}.',
            click:
              'Step 2 (click text "Send"): No visible element matched text "Send" within 0.5 s; it is in an iframe: add "frame":{"css":"#contact"} to the target.',
            // Frames inside frames: the whole way there, outermost first.
            nested:
              'Step 2 (expectText "Deep text"): Not found within 0.5 s; it is in an iframe: add "frame":[{"css":"iframe.shell"},{"css":"iframe[title=\'Inner box\']"}].',
            // Too long whole: the label gives way (here, all but its number); the hint stays whole.
            wait: 'Step 2: Not visible within 0.5 s; it is in an iframe: add "frame":[{"css":"iframe.shell"},{"css":"iframe[title=\'Inner box\']"}] to the target.',
            three:
              'Step 2 (expectText "Hey"): Not found within 1 s; it is in 3 iframes: add "frame":{"css":"iframe.a"} or "frame":{"css":"iframe.b"} (1 more not named).',
            'in-page':
              'Step 2 (expectText "Page text" in iframe css "#contact"): Not found within 0.5 s; it is not in that iframe but in the page itself: remove "frame".',
            other:
              'Step 2 (click…): Not found within 0.5 s; it is not in that iframe but in another: use "frame":{"css":"iframe[data-testid=\'promo\']"} in the target.',
            // Nowhere, or only in a frame nobody sees: nothing to add.
            nowhere:
              'Step 2 (expectText "Nowhere at all"): The text "Nowhere at all" did not appear within 0.5 s.',
            hidden:
              'Step 2 (expectText "Hidden frame text"): The text "Hidden frame text" did not appear within 0.5 s.',
            passes: undefined,
          });
          for (const reason of Object.values(reasons))
            expect(reason?.length ?? 0).toBeLessThanOrEqual(REASON_MAX);
          // Looking elsewhere is bounded: the step's own wait, the look and the screenshot.
          const text = ledger.cases.find((c) => c.id === 'text')!;
          const looked = text.steps!.at(-1)!;
          const shot = text.shots!.at(-1)!;
          expect(shot.atMs! - looked.endMs).toBeLessThan(ELSEWHERE_TIMEOUT_MS + 3_000);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'judges what frames show like the page: transparent, cut away, below where it shows, faded in',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const twice = { css: 'iframe.twice' };
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}frames-seen`,
            cases: [
              {
                id: 'seen',
                title: 'The whole page with its frames',
                steps: [{ action: 'screenshot', name: 'whole' }],
              },
              {
                id: 'kept',
                title: 'Scrolled before a full-page screenshot, and still there after it',
                steps: [
                  { action: 'scroll', frame: twice, to: 'bottom' },
                  { action: 'scroll', by: 1_000 },
                  { action: 'screenshot', name: 'whole' },
                  { action: 'scroll', by: 1 },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['seen', 'passed'],
            ['kept', 'passed'],
          ]);
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const shotOf = (index: number, name: string) =>
            fs
              .readFileString(
                path.join(dir, ledger.cases[index]!.shots!.find((s) => s.name === name)!.page!),
              )
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          const find = (page: ShotPage, target: Target) => resolveHighlight(target, page);

          const whole = yield* shotOf(0, 'whole');
          const scale = whole.scale;
          const inFrame = (start: string) =>
            whole.candidates.find((c) => c.frame !== undefined && c.text?.startsWith(start));
          expect(whole.frames?.map((f) => f.classes?.[0])).toEqual([
            'faint',
            'cut',
            'twice',
            'fade',
          ]);
          // Seen through an almost transparent <iframe>, its text is not seen.
          expect(inFrame('Faint text')?.visible).toBe(false);
          expect(find(whole, { frame: { css: 'iframe.faint' }, text: 'Faint text' })).toEqual({
            _tag: 'missing',
            reason: 'the element was not visible when the screenshot was taken',
          });
          // The box around the frame cuts it off after 60 px: only that much of it shows, and what
          // is below is cut away, as in the page.
          expect(whole.frames?.[1]?.box.height).toBeCloseTo(60 * scale, 0);
          expect(inFrame('Shown part')).not.toHaveProperty('visible');
          expect(inFrame('Cut part')?.visible).toBe(false);
          // The frame's box is only the part that shows, so a highlight there says it is outside.
          expect(find(whole, { frame: { css: 'iframe.cut' }, text: 'Cut part' })).toEqual({
            _tag: 'missing',
            reason:
              'the element is outside the part of its frame css "iframe.cut" that shows on this screenshot',
          });
          // A copy below where the frame shows is left out, and said so.
          const top = find(whole, { frame: twice, role: 'button', name: 'Publish' });
          expect(top).toMatchObject({
            _tag: 'found',
            ignored:
              '1 more match outside the part of its frame css "iframe.twice" that shows on this screenshot was ignored',
          });
          // Scrolled through before the screenshot, the far frame's text faded in.
          expect(inFrame('Faded in')).toBeDefined();
          expect(inFrame('Faded in')).not.toHaveProperty('visible');
          expect(find(whole, { frame: { css: 'iframe.fade' }, text: 'Faded in' })._tag).toBe(
            'found',
          );
          // The transparent frame has no text to tell in the page facts.
          const texts = ledger.cases[0]!.facts?.frames?.map((f) => f.text) ?? [];
          expect(texts.some((t) => t?.includes('Shown part'))).toBe(true);
          expect(texts.some((t) => t?.includes('Faint'))).toBe(false);

          // The scroll-through leaves the frame where the step scrolled it: its second button
          // is the one that shows, below where the first one did.
          const kept = yield* shotOf(1, 'whole');
          const bottom = find(kept, { frame: twice, role: 'button', name: 'Publish' });
          expect(bottom).toMatchObject({ _tag: 'found', ignored: expect.any(String) });
          expect(bottom._tag === 'found' && top._tag === 'found' && bottom.box.y > top.box.y).toBe(
            true,
          );
          // And the page where the step scrolled it: one pixel further after it, not at its top.
          const marker = (page: ShotPage) =>
            page.candidates.find((c) => c.text === 'Middle marker')!.box.y / scale;
          expect(marker(yield* shotOf(1, 'step2-scroll'))).toBeCloseTo(500, 0);
          expect(marker(yield* shotOf(1, 'step4-scroll'))).toBeCloseTo(499, 0);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'saves images and links in page state, and checks links and images by alt text',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const preview = { css: 'iframe.preview' };
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}media`,
            cases: [
              {
                id: 'links',
                title: 'Links and logos',
                steps: [
                  {
                    action: 'expectLink',
                    target: { role: 'link', name: 'LinkedIn' },
                    href: 'linkedin.com/in/',
                  },
                  {
                    action: 'expectLink',
                    target: { role: 'link', name: 'About' },
                    href: '/about',
                    match: 'exact',
                  },
                  { action: 'expectLink', target: { alt: 'twitter' }, href: 'twitter.com/ada' },
                  { action: 'waitFor', target: { alt: 'Globex' } },
                  {
                    action: 'expectLink',
                    target: { frame: preview, role: 'link', name: 'Site' },
                    href: 'https://ada.example/',
                    match: 'exact',
                  },
                  { action: 'waitFor', target: { frame: preview, alt: 'Frame logo' } },
                  { action: 'screenshot', name: 'whole' },
                ],
              },
              {
                id: 'wrong',
                title: 'A link that goes elsewhere',
                steps: [
                  {
                    action: 'expectLink',
                    target: { role: 'link', name: 'LinkedIn' },
                    href: 'twitter.com',
                    timeoutMs: 1_000,
                  },
                ],
              },
              {
                id: 'not-link',
                title: 'A heading is not a link',
                steps: [
                  {
                    action: 'expectLink',
                    target: { role: 'heading', name: 'Ada Lovelace' },
                    href: 'ada',
                  },
                ],
              },
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            ['links', 'passed', undefined],
            [
              'wrong',
              'failed',
              'Step 1 (expectLink link "LinkedIn" contains "twitter.com"): The link goes to https://www.linkedin.com/in/ada, which does not contain "twitter.com".',
            ],
            [
              'not-link',
              'failed',
              'Step 1 (expectLink heading "Ada Lovelace" contains "ada"): The element matching heading "Ada Lovelace" is not a link: neither it nor an element around it has an address.',
            ],
          ]);
          // The facts list what the page shows: logos by alt text and source, social links.
          const facts = ledger.cases[0]!.facts!;
          expect(facts.images).toEqual([
            { alt: 'Acme logo', src: `${url}pic.png`, width: 80, height: 40 },
            { alt: 'Globex', width: 60, height: 30 },
            { alt: 'Inline badge', src: 'data:image/png;base64,…', width: 20, height: 20 },
            { alt: 'Twitter', src: `${url}pic.png`, width: 16, height: 16 },
          ]);
          expect(facts.links).toEqual([
            { text: 'LinkedIn', href: 'https://www.linkedin.com/in/ada' },
            { text: 'About', href: `${url}about` },
            { text: 'Twitter', href: 'https://twitter.com/ada' },
          ]);
          expect(facts.frames?.[0]).toMatchObject({
            images: [{ alt: 'Frame logo', src: `${url}pic.png`, width: 30, height: 30 }],
            links: [{ text: 'Site', href: 'https://ada.example/' }],
          });
          // The page state of a screenshot has them too, and highlights find images by alt text.
          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const shot = ledger.cases[0]!.shots!.find((s) => s.name === 'whole')!;
          const whole = yield* fs
            .readFileString(path.join(dir, shot.page!))
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          const acme = whole.candidates.find((c) => c.alt === 'Acme logo');
          expect(acme).toMatchObject({ tag: 'img', src: `${url}pic.png` });
          expect(whole.candidates.find((c) => c.alt === 'Globex')).toMatchObject({ tag: 'svg' });
          expect(whole.candidates.find((c) => c.alt === 'Inline badge')?.src).toBe(
            'data:image/png;base64,…',
          );
          expect(whole.candidates.find((c) => c.text === 'About')?.href).toBe(`${url}about`);
          expect(resolveHighlight({ alt: 'Globex' }, whole)._tag).toBe('found');
          expect(resolveHighlight({ frame: preview, alt: 'Frame logo' }, whole)._tag).toBe('found');
          // Highlights take the CSS steps take: attributes, what an element is in, frames too.
          for (const target of [
            { css: '.clients img[alt="Acme logo"]' },
            { css: 'footer > a[href*="linkedin.com/in/"]' },
            { css: 'section.clients > svg[role=img]' },
            { frame: { css: 'iframe[data-test="preview"]' }, css: 'a[href^="https://ada"]' },
            { frame: { css: 'body > iframe.preview' }, css: 'body img' },
          ] satisfies ReadonlyArray<Target>)
            expect(resolveHighlight(target, whole)._tag, JSON.stringify(target)).toBe('found');
          expect(resolveHighlight({ css: 'section > a' }, whole)._tag).toBe('missing');
          // The evidence pack points at each screenshot's page state.
          const pack = JSON.parse(yield* fs.readFileString(path.join(dir, 'evidence.json')));
          expect(pack.cases[0].shots.find((s: { name: string }) => s.name === 'whole').page).toBe(
            shot.page,
          );
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'continues a case on the page the case before it made, even after that case failed',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url: `${url}make`,
            cases: [
              {
                id: 'generate',
                title: 'Generate a page',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'Generate' } },
                  { action: 'expectText', text: 'Something else', timeoutMs: 500 },
                ],
              },
              {
                id: 'url',
                title: 'It has a URL of its own',
                continue: true,
                steps: [{ action: 'expectUrl', includes: '/generated/' }],
              },
              {
                id: 'heading',
                title: 'It shows its heading',
                continue: true,
                steps: [{ action: 'expectText', text: 'Your generated page' }],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.continuedFrom])).toEqual([
            ['generate', 'failed', undefined],
            ['url', 'passed', 'generate'],
            ['heading', 'passed', 'url'],
          ]);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    60_000,
  );
  it.live(
    'checks that text does not show, in text, alt text and labels, once the page shows something',
    () =>
      Effect.gen(function* () {
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const preview = { css: 'iframe.preview' };
        const absent = (id: string, step: Record<string, unknown>, goto?: string) => ({
          id,
          title: id,
          ...(goto === undefined ? { continue: true } : {}),
          steps: [
            ...(goto !== undefined ? [{ action: 'goto', url: goto }] : []),
            { action: 'expectNoText', ...step },
          ],
        });
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              absent('logo', { text: 'Acme' }, '/absence'),
              absent('svg', { text: 'globex' }),
              absent('tagline', { text: 'Initech' }),
              absent('in-frame', { text: 'Hooli' }),
              absent('frame', { text: 'Hooli', frame: preview }),
              absent('scoped', { text: 'Acme', target: { css: 'h1' } }),
              absent('nowhere', { text: 'Wayne Enterprises' }),
              absent('late', { text: 'Late sample' }, '/late-text'),
              absent('slow', { text: 'Acme' }, '/slow-render'),
              absent('blank', { text: 'Acme', timeoutMs: 500 }, '/blank'),
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            [
              'logo',
              'failed',
              'Step 2 (expectNoText "Acme"): "Acme" is on the page (image alt "Acme logo" in .clients).',
            ],
            [
              'svg',
              'failed',
              'Step 1 (expectNoText "globex"): "globex" is on the page (image alt "Globex" in .clients).',
            ],
            [
              'tagline',
              'failed',
              'Step 1 (expectNoText "Initech"): "Initech" is on the page (text "Trusted by Initech" in .tagline).',
            ],
            [
              'in-frame',
              'failed',
              'Step 1 (expectNoText "Hooli"): "Hooli" is on the page, in iframe css "iframe.preview" (image alt "Hooli").',
            ],
            [
              'frame',
              'failed',
              'Step 1 (expectNoText "Hooli" in iframe css "iframe.preview"): "Hooli" is in that frame (image alt "Hooli").',
            ],
            ['scoped', 'passed', undefined],
            ['nowhere', 'passed', undefined],
            [
              'late',
              'failed',
              'Step 2 (expectNoText "Late sample"): "Late sample" is on the page (text "Ready Late sample").',
            ],
            [
              'slow',
              'failed',
              'Step 2 (expectNoText "Acme"): "Acme" is on the page (image alt "Acme logo").',
            ],
            [
              'blank',
              'blocked',
              'Step 2 (expectNoText "Acme"): Nothing showed on the page within 0.5 s, so there was nothing to look for "Acme" in.',
            ],
          ]);
          // A pass watches for a second, and no longer.
          const nowhere = ledger.cases.find((c) => c.id === 'nowhere')!.steps![0]!;
          expect(nowhere.endMs - nowhere.startMs).toBeGreaterThanOrEqual(1_000);
          expect(nowhere.endMs - nowhere.startMs).toBeLessThan(6_000);
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    90_000,
  );
  it.live(
    'never passes an absence check on a search that did not see everything',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        const absent = (id: string, goto: string, step: Record<string, unknown>) => ({
          id,
          title: id,
          steps: [
            { action: 'goto', url: goto },
            { action: 'expectNoText', ...step },
          ],
        });
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              absent('ninth', '/nine-frames', { text: 'Sample client' }),
              absent('too-many', '/many-frames', { text: 'Sample', timeoutMs: 500 }),
              absent('late', '/late-frame', { text: 'Late client' }),
              absent('empty', '/empty-frame', { text: 'Sample', timeoutMs: 500 }),
              absent('unreadable', '/broken-frame', { text: 'Sample', timeoutMs: 500 }),
              absent('tiny-and-blank', '/trackers', { text: 'Sample', timeoutMs: 2_000 }),
              absent('pixel-text', '/pixel-text', { text: 'Sample tracker' }),
              absent('thin', '/thin-frame', { text: 'Forbidden' }),
              absent('written', '/written-late', { text: 'Sample written' }),
              absent('scoped', '/many-frames', {
                text: 'Sample',
                target: { css: 'section.about' },
              }),
              absent('shadow-text', '/shadow', { text: 'Forbidden' }),
              absent('shadow-alt', '/shadow', { text: 'Shadow logo' }),
              absent('slotted', '/shadow', { text: 'Slotted sample' }),
              absent('shadow-frame', '/shadow', { text: 'Shadow frame text' }),
              absent('closed', '/closed', { text: 'Forbidden' }),
              absent('closed-frame', '/closed', { text: 'Framed secret' }),
              absent('closed-scoped', '/closed', { text: 'Forbidden', target: { css: 'p.intro' } }),
              absent('closed-faded', '/closed', { text: 'Ghost secret' }),
              absent('css-icon', '/closed', { text: 'Anything' }),
              absent('closed-flash', '/closed-flash', { text: 'Flash secret' }),
              absent('slotted-frame', '/slotted-frame', {
                text: 'Slotted frame text',
                target: { css: 'section.inner' },
              }),
              absent('labelled', '/labelled', { text: 'Unrelated' }),
              absent('labelled-hidden', '/labelled', { text: 'Hidden name' }),
              absent('labelled-shadow', '/labelled', { text: 'Shadow name' }),
              absent('faded-frame', '/composed', { text: 'Faded frame text' }),
              absent('faded-slot', '/composed', { text: 'Slot' }),
              absent('elsewhere', '/frames-elsewhere', {
                text: 'F1',
                target: { css: 'section.about' },
              }),
              absent('inside', '/frames-inside', {
                text: 'Sample',
                target: { css: 'section.gallery' },
                timeoutMs: 500,
              }),
              {
                id: 'shadow-seen',
                title: 'shadow-seen',
                steps: [
                  { action: 'goto', url: '/shadow' },
                  { action: 'expectText', text: 'Forbidden' },
                  { action: 'screenshot', name: 'whole' },
                ],
              },
              absent('own-label', '/roots', { text: 'Forbidden', target: { role: 'button' } }),
              absent('own-alt', '/roots', { text: 'Acme', target: { css: 'img.logo' } }),
              absent('image-root', '/roots', { text: 'Globex', target: { css: 'img.logo' } }),
              absent('transparent', '/roots', { text: 'sample' }),
              absent('transparent-alt', '/roots', { text: 'Ghost' }),
            ],
          } as never);
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status, c.reason])).toEqual([
            [
              'ninth',
              'failed',
              'Step 2 (expectNoText "Sample client"): "Sample client" is on the page, in iframe css "iframe.f9" (text "Sample client").',
            ],
            [
              'too-many',
              'blocked',
              'Step 2 (expectNoText "Sample"): Not everything could be looked at (the page shows 21 frames, more than the 20 that are read), so it cannot be told that "Sample" is not there.',
            ],
            [
              'late',
              'failed',
              'Step 2 (expectNoText "Late client"): "Late client" is on the page, in iframe css "iframe.late" (text "Late client").',
            ],
            [
              'empty',
              'blocked',
              'Step 2 (expectNoText "Sample"): Not everything could be looked at (the frame iframe css "iframe.empty" showed nothing within 0.5 s), so it cannot be told that "Sample" is not there.',
            ],
            [
              'unreadable',
              'blocked',
              'Step 2 (expectNoText "Sample"): Not everything could be looked at (the frame iframe css "iframe.broken" could not be read), so it cannot be told that "Sample" is not there.',
            ],
            // 1×1 frames that stay empty or cannot be read, and a blank one, do not block.
            ['tiny-and-blank', 'passed', undefined],
            // What small frames show is read all the same.
            [
              'pixel-text',
              'failed',
              'Step 2 (expectNoText "Sample tracker"): "Sample tracker" is on the page, in iframe css "iframe.pixel" (text "Sample tracker").',
            ],
            [
              'thin',
              'failed',
              'Step 2 (expectNoText "Forbidden"): "Forbidden" is on the page, in iframe css "iframe.thin" (text "Forbidden").',
            ],
            // A blank frame is watched for the whole wait, not only the 1 s watch.
            [
              'written',
              'failed',
              'Step 2 (expectNoText "Sample written"): "Sample written" is on the page, in iframe css "iframe.written" (text "Sample written").',
            ],
            // The 21 frames elsewhere on the page do not count for a check of one section.
            ['scoped', 'passed', undefined],
            [
              'shadow-text',
              'failed',
              'Step 2 (expectNoText "Forbidden"): "Forbidden" is on the page (text "Forbidden").',
            ],
            [
              'shadow-alt',
              'failed',
              'Step 2 (expectNoText "Shadow logo"): "Shadow logo" is on the page (image alt "Shadow logo").',
            ],
            [
              'slotted',
              'failed',
              'Step 2 (expectNoText "Slotted sample"): "Slotted sample" is on the page (text "Slotted sample" in .card).',
            ],
            [
              'shadow-frame',
              'failed',
              'Step 2 (expectNoText "Shadow frame text"): "Shadow frame text" is on the page, in iframe css "iframe.shadowed" (text "Shadow frame text").',
            ],
            // A closed shadow root is read through CDP, whatever light content its host has.
            [
              'closed',
              'failed',
              'Step 2 (expectNoText "Forbidden"): "Forbidden" is on the page (text "Forbidden").',
            ],
            [
              'closed-frame',
              'failed',
              'Step 2 (expectNoText "Framed secret"): "Framed secret" is on the page, in iframe css "iframe.chat" (text "Framed secret").',
            ],
            ['closed-scoped', 'passed', undefined],
            ['closed-faded', 'passed', undefined],
            // A custom element drawn only by CSS, without a shadow root, blocks nothing.
            ['css-icon', 'passed', undefined],
            // Text that shows in a closed root only for a moment during the watch is seen.
            [
              'closed-flash',
              'failed',
              'Step 2 (expectNoText "Flash secret"): "Flash secret" is on the page (text "Flash secret").',
            ],
            // A frame slotted into the section looked in is inside it.
            [
              'slotted-frame',
              'failed',
              'Step 2 (expectNoText "Slotted frame text" in css "section.inner"): "Slotted frame text" is in that element (text "Slotted frame text").',
            ],
            // aria-labelledby is read, in the page and in shadow roots, and breaks nothing.
            ['labelled', 'passed', undefined],
            [
              'labelled-hidden',
              'failed',
              'Step 2 (expectNoText "Hidden name"): "Hidden name" is on the page (ARIA label "Hidden name").',
            ],
            [
              'labelled-shadow',
              'failed',
              'Step 2 (expectNoText "Shadow name"): "Shadow name" is on the page (ARIA label "Shadow name").',
            ],
            // Opacity follows the composed tree: a transparent host, a transparent slot.
            ['faded-frame', 'passed', undefined],
            ['faded-slot', 'passed', undefined],
            // Frames elsewhere on the page do not count for a scoped check; those inside do.
            ['elsewhere', 'passed', undefined],
            [
              'inside',
              'blocked',
              'Step 2 (expectNoText "Sample" in css "section.gallery"): Not everything could be looked at (where it looks shows 21 frames, more than the 20 that are read), so it cannot be told that "Sample" is not there.',
            ],
            ['shadow-seen', 'passed', undefined],
            [
              'own-label',
              'failed',
              'Step 2 (expectNoText "Forbidden" in button): "Forbidden" is in that element (ARIA label "Forbidden").',
            ],
            [
              'own-alt',
              'failed',
              'Step 2 (expectNoText "Acme" in css "img.logo"): "Acme" is in that element (image alt "Acme logo").',
            ],
            ['image-root', 'passed', undefined],
            ['transparent', 'passed', undefined],
            ['transparent-alt', 'passed', undefined],
          ]);
          // Screenshots and page facts see open shadow roots too.
          const seen = ledger.cases.find((c) => c.id === 'shadow-seen')!;
          expect(seen.facts?.images?.map((image) => image.alt)).toContain('Shadow logo');
          const fs = yield* FileSystem.FileSystem;
          const shot = seen.shots!.find((s) => s.name === 'whole')!;
          const saved = yield* fs
            .readFileString(path.join(root, '.screw-bugs', 'runs', jobId, shot.page!))
            .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          expect(resolveHighlight({ text: 'Forbidden' }, saved)._tag).toBe('found');
          expect(resolveHighlight({ alt: 'Shadow logo' }, saved)._tag).toBe('found');
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  );

  it.live(
    'reads a whole document for an absence, or says it could not, and matches CSS as Chromium does',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const page = yield* Effect.tryPromise(() => browser.newPage());
        const search = {
          text: 'Needle',
          max: 60,
          opacity: 1,
          nodesMax: 200_000,
          labelsMax: 20_000,
        };
        const find = (options: Partial<typeof search> = {}) =>
          Effect.tryPromise(() =>
            page.locator(':root').evaluate(findText, { ...search, ...options }),
          );
        // Alt text far past the first 5,000 images is found.
        yield* Effect.tryPromise(() =>
          page.setContent(
            `<p>Logos</p>${'<img alt="x" width="2" height="2">'.repeat(6_000)}<img alt="Needle logo" width="2" height="2">`,
          ),
        );
        expect(yield* find()).toEqual({ _tag: 'found', as: 'alt', value: 'Needle logo' });
        // Past what it reads, it says so rather than that the text is absent.
        expect(yield* find({ text: 'Nowhere', labelsMax: 1_000 })).toEqual({
          _tag: 'incomplete',
          reason: 'it holds more than the 1000 images and labelled elements that are read',
        });
        yield* Effect.tryPromise(() =>
          page.setContent(`${'<p>Line</p>'.repeat(100)}<p>Needle</p>`),
        );
        expect(yield* find({ text: 'Nowhere', nodesMax: 50 })).toEqual({
          _tag: 'incomplete',
          reason: 'it holds more than 50 elements and text nodes, more than are read',
        });
        expect((yield* find({ nodesMax: 1_000 }))._tag).toBe('found');
        // Nothing transparent shows yet, so there is nothing to look at.
        yield* Effect.tryPromise(() =>
          page.setContent(
            '<div style="opacity: 0"><p>Soon</p><img alt="x" width="9" height="9"></div>',
          ),
        );
        expect(
          yield* Effect.tryPromise(() =>
            page.locator(':root').evaluate(hasContent, { opacity: 1 }),
          ),
        ).toBe(false);

        // Attribute selectors give what Chromium's own give, or refuse what was cut short. (Chromium
        // does not take the `s` flag at all, so it is checked in the unit tests only.)
        yield* Effect.tryPromise(() => page.goto(`${url}case`));
        const state = yield* Effect.tryPromise(() =>
          page.evaluate(captureState, {
            fullPage: false,
            max: 400,
            textMax: 200,
            urlMax: 300,
            attrsMax: 12,
            attrValueMax: 120,
            nodesMax: 800,
          }),
        );
        const saved = Schema.decodeUnknownSync(ShotPage)({
          version: 1,
          url: `${url}case`,
          width: 1280,
          height: 720,
          candidates: state.candidates,
          nodes: state.nodes,
          scale: state.scale,
        });
        const keyOf = (box: { x: number; y: number }) =>
          saved.candidates.find((c) => c.box.x === box.x && c.box.y === box.y)?.attrs?.['data-k'];
        for (const css of [
          '[type=text]',
          '[type=CHECKBOX]',
          '[data-kind=x]',
          '[data-kind=x i]',
          '[data-kind=X]',
          '[lang|=en]',
          '[lang=en-US]',
          '[data-name="é" i]',
          'svg[type=text]',
          'svg[type=text i]',
          'div:not([lang=EN-US])',
        ]) {
          const chromium = yield* Effect.tryPromise(() =>
            page.evaluate(
              (selector) =>
                Array.from(
                  (globalThis as any).document.querySelectorAll(selector) as ArrayLike<any>,
                ).map((el) => el.getAttribute('data-k')),
              css,
            ),
          );
          const ours = resolveTarget({ css }, saved);
          expect(chromium.length, css).toBeLessThanOrEqual(1);
          expect(ours._tag === 'found' ? keyOf(ours.box) : undefined, css).toBe(
            chromium[0] ?? undefined,
          );
        }
        // Chromium sees its end; what was saved does not, so the highlight is refused in words.
        expect(yield* Effect.tryPromise(() => page.locator('[data-long$=b]').count())).toBe(1);
        expect(resolveTarget({ css: '[data-long$=b]' }, saved)).toEqual({
          _tag: 'missing',
          reason: expect.stringContaining('was not saved whole with the screenshot'),
        });
      }).pipe(Effect.scoped),
    60_000,
  );
  it.live(
    'reads closed roots of a frame in a process of its own, and decodes what CDP answers',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. Site isolation forced, so the frame of another
        // site runs in a process of its own, as on the web.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium
              .launch({ channel: 'chrome', args: ['--site-per-process'] })
              .catch(() => chromium.launch({ args: ['--site-per-process'] })),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(`${url}oop`);
        // The frame really is in a process of its own: it has a CDP session of its own.
        const own = yield* Effect.tryPromise(async () => {
          const [pw] = browser.contexts()[0]!.pages();
          const frame = pw!.frames()[1]!;
          const cdp = await pw!.context().newCDPSession(frame);
          await cdp.detach();
          return true;
        });
        expect(own).toBe(true);
        const remote = { css: 'iframe.remote' };
        const seen = yield* session.page.watchText(
          'Forbidden remote',
          { frames: [remote] },
          1_000,
          { timeoutMs: 5_000 },
        );
        expect(seen).toEqual({
          _tag: 'shown',
          seen: { as: 'text', value: 'Forbidden remote', frames: [] },
        });
        const absent = yield* session.page.watchText(
          'Nothing like it',
          { frames: [remote] },
          1_000,
          {
            timeoutMs: 2_000,
          },
        );
        expect(absent).toEqual({ _tag: 'absent' });
        // No mark is left behind in either process.
        const pages = yield* Effect.tryPromise(async () => {
          const [pw] = browser.contexts()[0]!.pages();
          return Promise.all(
            pw!
              .frames()
              .map((frame) =>
                frame.evaluate(() => (globalThis as any)[Symbol.for('screw-bugs/absence')] ?? null),
              ),
          );
        });
        expect(pages).toEqual([null, null]);
        // CDP's answers are decoded: one that does not fit is refused, not trusted.
        const ok = { result: { value: { _tag: 'found', as: 'text', value: 'Hi', index: 0 } } };
        expect(Schema.decodeUnknownExit(CdpCalled)(ok)._tag).toBe('Success');
        for (const bad of [
          { result: { value: { _tag: 'found', as: 'text', value: 3, index: 0 } } },
          { result: { value: { _tag: 'maybe' } } },
          { result: {} },
        ])
          expect(Schema.decodeUnknownExit(CdpCalled)(bad)._tag).toBe('Failure');
        expect(
          Schema.decodeUnknownExit(CdpDocument)({ root: { backendNodeId: 1, children: [{}] } })
            ._tag,
        ).toBe('Failure');
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'a context that fails to close changes neither a session nor an annotated copy',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const real = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // Every context it makes closes, then says it failed to.
        const browser = new Proxy(real, {
          get: (target, key) => {
            if (key === 'newContext')
              return async (options?: Parameters<typeof real.newContext>[0]) => {
                const context = await target.newContext(options);
                const close = context.close.bind(context);
                context.close = async (...args) => {
                  await close(...args);
                  throw new Error('close failed');
                };
                return context;
              };
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const image = path.join(root, 'shot.png');
        const shot = yield* Effect.gen(function* () {
          const session = yield* newSession(browser, 'desktop', undefined);
          yield* session.page.goto(url);
          const shot = yield* session.page.screenshot(image, { fullPage: false });
          // Closing says nothing went wrong with a video it never had.
          expect(yield* session.close).toEqual({ videoProblem: undefined });
          return shot;
        }).pipe(Effect.scoped);
        const out = path.join(root, 'annotated.png');
        const written = yield* annotateAll(browser, [
          {
            image,
            out,
            width: shot.width,
            height: shot.height,
            marks: [{ box: { x: 10, y: 10, width: 100, height: 40 }, color: 'red', label: '1' }],
          },
        ]);
        expect(written).toEqual([out]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'drops page state that does not decode, and says so for a frame',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(url);
        const [pw] = browser.contexts()[0]!.pages();
        // Boxes as strings of digits: the page function still runs, but what it gives does not fit.
        const garbled =
          "<script>Element.prototype.getBoundingClientRect = function () { return { left: '5', top: '5', right: '60', bottom: '30', width: '55', height: '25', x: '5', y: '5' }; };</script>";
        const frame = `<iframe srcdoc="<button>Inside</button>${garbled.replace(/"/g, '&quot;')}" style="width: 400px; height: 200px"></iframe>`;
        yield* Effect.tryPromise(() => pw!.setContent(`<button>Main</button>${frame}`));
        const shot = yield* session.page.screenshot(path.join(root, 'a.png'), {
          fullPage: false,
        });
        // The frame's state is dropped, with why; the page's own is kept.
        expect(shot.frames?.[0]?.unread).toBe('what its document gave could not be read');
        expect(shot.candidates.some((c) => c.text === 'Main')).toBe(true);
        expect(shot.candidates.some((c) => c.frame !== undefined)).toBe(false);
        // The page's own state garbled: the screenshot is still taken, with nothing to name.
        yield* Effect.tryPromise(() => pw!.setContent(`<button>Main</button>${garbled}`));
        const bare = yield* session.page.screenshot(path.join(root, 'b.png'), {
          fullPage: false,
        });
        expect(bare.width).toBeGreaterThan(0);
        expect(bare.candidates).toEqual([]);
        // What `contentOf` and `nearText` give is decoded too; one that does not fit is refused.
        expect(Schema.decodeUnknownExit(ContentBox)(undefined)._tag).toBe('Success');
        expect(
          Schema.decodeUnknownExit(ContentBox)({ x: '1', y: 0, width: 1, height: 1 })._tag,
        ).toBe('Failure');
        expect(Schema.decodeUnknownExit(NearText)('Hi')._tag).toBe('Success');
        expect(Schema.decodeUnknownExit(NearText)(42)._tag).toBe('Failure');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'blocks an absence check on a frame whose description does not decode, and drops it from shots',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(url);
        const [pw] = browser.contexts()[0]!.pages();
        // The frame shows, but says it is visible with a string: its description does not fit.
        yield* Effect.tryPromise(() =>
          pw!.setContent(
            `<p>Page</p><iframe class="f" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>` +
              "<script>HTMLIFrameElement.prototype.checkVisibility = function () { return 'yes'; };</script>",
          ),
        );
        // Unknown, so the text cannot be told absent: blocked, never passed.
        const watched = yield* session.page.watchText('Nowhere', { frames: [] }, 400, {
          timeoutMs: 800,
        });
        expect(watched).toEqual({
          _tag: 'incomplete',
          reason: expect.stringContaining('a frame in the page could not be read'),
        });
        // A screenshot is still taken, without the frame it could not describe.
        const shot = yield* session.page.screenshot(path.join(root, 'a.png'), {
          fullPage: false,
        });
        expect(shot.frames).toBeUndefined();
        expect(shot.candidates.some((c) => c.text === 'Page')).toBe(true);
        // A description without what it must have is refused too.
        expect(Schema.decodeUnknownExit(FrameInfo)({ tag: 'iframe' })._tag).toBe('Failure');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'never calls a frame unique beside one it could not read, and blocks a scroll to Infinity',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        const engine = Engine.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              BrowserPlaywright,
              storageAt(root),
              AccountBookEmpty,
              NotifierSilent,
              ReportRendererHtml,
            ),
          ),
        );
        yield* Effect.gen(function* () {
          const engine = yield* Engine;
          const jobId = yield* engine.startRun({
            version: 1,
            url,
            cases: [
              {
                id: 'unread',
                title: 'Two matching frames, one unread',
                steps: [
                  { action: 'goto', url: '/frames-unread' },
                  { action: 'screenshot', name: 'unread' },
                ],
              },
              {
                id: 'read',
                title: 'One matching frame, all read',
                steps: [
                  { action: 'goto', url: '/frames-read' },
                  { action: 'screenshot', name: 'read' },
                ],
              },
              {
                id: 'scroll',
                title: 'A page scrolled to Infinity',
                steps: [
                  { action: 'goto', url: '/scroll-infinite' },
                  { action: 'scroll', by: 200 },
                ],
              },
            ],
          });
          const ledger = yield* engine.awaitRun(jobId);
          expect(ledger.cases.map((c) => [c.id, c.status])).toEqual([
            ['unread', 'passed'],
            ['read', 'passed'],
            ['scroll', 'blocked'],
          ]);
          // Its answer does not fit: the step is blocked, never passed with it.
          expect(ledger.cases[2]!.reason).toContain('The page gave an answer that does not fit');

          const dir = path.join(root, '.screw-bugs', 'runs', jobId);
          const sidecar = (index: number, name: string) =>
            fs
              .readFileString(
                path.join(dir, ledger.cases[index]!.shots!.find((s) => s.name === name)!.page!),
              )
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ShotPage))));
          const highlight = { frame: { css: 'iframe.f' }, text: 'Inside' };
          // The frame it could not read is left out, but counted: the one saved is not unique.
          const unread = yield* sidecar(0, 'unread');
          expect(unread.frames).toHaveLength(1);
          expect(unread.framesUnread).toBe(1);
          expect(resolveHighlight(highlight, unread)).toEqual({
            _tag: 'ambiguous',
            reason:
              '1 other frame beside it could not be read, so the frame cannot be told apart for sure',
          });
          // Every frame read: the one that matches gets its box.
          const read = yield* sidecar(1, 'read');
          expect(read.frames).toHaveLength(2);
          expect(read.framesUnread).toBeUndefined();
          expect(resolveHighlight(highlight, read)._tag).toBe('found');
        }).pipe(Effect.provide(engine));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  /** Each page an action test opens is served at its own path, so it is a real document load. */
  let actPages = 0;
  const servedPage = (html: string) => {
    const path = `/acted-${++actPages}`;
    pages[path] = `<!doctype html><title>Acted</title>${html}`;
    return `${url}${path.slice(1)}`;
  };
  /**
   * Everything the page could notice, as its own code sees it. `got`: each event a capture
   * listener on window saw (input, focus, scrolling, selection, transitions and animations, page
   * errors), as `[type, clientX, clientY, when, target, detail]`. `seen`: what its observers gave
   * (mutations, resizes, intersections) and what it logged as an error, each in its own order.
   */
  const GOT = `<script>(() => {
    const got = (window.got = []);
    const seen = (window.seen = { mutation: [], resize: [], intersection: [], console: [] });
    const name = (n) => n === window ? 'window' : n === document ? 'document'
      : n && n.nodeType === 1 ? n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') : n ? n.nodeName : null;
    const detail = (e) => e.key ?? e.inputType ?? e.propertyName ?? e.animationName ?? (e.message || null);
    for (const type of [
      'pointerover', 'pointerenter', 'pointermove', 'pointerdown', 'pointerup', 'pointerout',
      'pointerleave', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'mouseover',
      'mouseenter', 'mousemove', 'mousedown', 'mouseup', 'mouseout', 'mouseleave', 'click',
      'dblclick', 'auxclick', 'contextmenu', 'wheel', 'dragstart', 'keydown', 'keypress', 'keyup',
      'beforeinput', 'input', 'change', 'select', 'submit', 'compositionstart', 'compositionend',
      'focus', 'blur', 'focusin', 'focusout', 'scroll', 'scrollend', 'resize', 'selectionchange',
      'transitionrun', 'transitionstart', 'transitionend', 'transitioncancel', 'animationstart',
      'animationiteration', 'animationend', 'animationcancel', 'error', 'unhandledrejection',
    ])
      addEventListener(type, (e) => got.push([type, e.clientX ?? null, e.clientY ?? null, Date.now(), name(e.target), detail(e)]), true);
    const error = console.error;
    console.error = (...args) => { seen.console.push(args.map(String).join(' ')); return error.apply(console, args) };
    new MutationObserver((records) => { for (const r of records) seen.mutation.push([r.type, name(r.target), r.attributeName, r.addedNodes.length, r.removedNodes.length]) })
      .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    const resize = new ResizeObserver((entries) => { for (const e of entries) seen.resize.push([name(e.target), Math.round(e.contentRect.width), Math.round(e.contentRect.height)]) });
    const intersection = new IntersectionObserver((entries) => { for (const e of entries) seen.intersection.push([name(e.target), e.isIntersecting]) });
    for (const e of document.querySelectorAll('*')) { resize.observe(e); intersection.observe(e) }
  })()</script>`;

  /** A real browser: the installed Chrome, else Playwright's own. Boundary: Playwright promises. */
  const launched = Effect.acquireRelease(
    Effect.tryPromise(() => chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch())),
    (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
  );

  /**
   * A session on a real browser, on a served page made of `html`, with Playwright's own handle on
   * it to read what the page got. Without `observed`, the input it gets is not watched.
   */
  const sessionOn = (
    html: string,
    observed = true,
    given?: Chromium,
    device: 'desktop' | 'mobile' = 'desktop',
  ) =>
    Effect.gen(function* () {
      const browser = given ?? (yield* launched);
      const session = yield* newSession(browser, device, undefined, observed);
      yield* session.page.goto(servedPage(html));
      const pw = browser.contexts().at(-1)!.pages()[0]!;
      const read = <A>(expression: string) => Effect.tryPromise(() => pw.evaluate<A>(expression));
      return { session, read, pw, viewport: pw.viewportSize()! };
    });
  type On = Effect.Success<ReturnType<typeof sessionOn>>;

  /** A step's outcome: what the action gave, or the message it failed with. */
  const outcome = (act: Effect.Effect<ActionTrace, PageActionFailed>) =>
    act.pipe(
      Effect.map((trace): { trace: ActionTrace; error: string | undefined } => ({
        trace,
        error: undefined,
      })),
      Effect.catchTag('PageActionFailed', (e) =>
        Effect.succeed({ trace: {} as ActionTrace, error: e.message }),
      ),
    );

  /**
   * Where the page's selection and focus ended up: the selection's ends (each node as a path of
   * child indexes from the document) and type, the focused element, and every field's value and
   * selection.
   */
  const SELECTION = `(() => {
    const path = (n) => { const at = []; for (; n && n.parentNode; n = n.parentNode) at.unshift([...n.parentNode.childNodes].indexOf(n)); return n === document ? at.join('/') : null };
    const s = getSelection();
    return {
      anchor: [path(s.anchorNode), s.anchorOffset],
      focus: [path(s.focusNode), s.focusOffset],
      type: s.type,
      text: s.toString(),
      active: path(document.activeElement),
      fields: [...document.querySelectorAll('input, textarea')].map((e) => {
        let range = null;
        try { range = [e.selectionStart, e.selectionEnd, e.selectionDirection] } catch {}
        return [path(e), e.value, range];
      }),
    };
  })()`;

  /**
   * Runs `act` on a page made of `html` with the input watched, then again without, and checks
   * that the page got the same events at the same points, ended up with the same selection and
   * focus, and the step came out the same, so that recording changed nothing. Gives what it gave
   * with the input watched.
   */
  const unchanged = <A extends { readonly error: string | undefined }>(
    html: string,
    act: (on: On) => Effect.Effect<A, unknown>,
  ) =>
    Effect.gen(function* () {
      const browser = yield* launched;
      const runs = [];
      for (const observed of [true, false]) {
        const on = yield* sessionOn(html + GOT, observed, browser);
        const result = yield* act(on);
        const got = yield* on.read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        const seen = yield* on.read<Record<string, ReadonlyArray<unknown>>>('seen');
        const selection = yield* on.read<unknown>(SELECTION);
        runs.push({ result, got, seen, selection, on });
      }
      const [watched, plain] = runs as [(typeof runs)[0], (typeof runs)[0]];
      expect(watched.result.error).toEqual(plain.result.error);
      // Every event, in order, on the same element at the same point; when is the page's own
      // business. Every observer record and logged error, the same.
      const selection = 'selectionchange';
      const events = (got: ReadonlyArray<ReadonlyArray<unknown>>) =>
        got
          .filter((e) => e[0] !== selection)
          .map(([type, x, y, , ...rest]) => [type, x, y, ...rest]);
      expect(events(watched.got)).toEqual(events(plain.got));
      expect(watched.seen).toEqual(plain.seen);
      // The selection and focus they ended with, exactly.
      expect(watched.selection).toEqual(plain.selection);
      // Which elements got a `selectionchange`, but not how many or when: the browser queues it
      // and merges those that come before it is sent, so their count varies between two runs
      // that are both unwatched (a fill gives its field two or three, by how its tasks fall).
      // What a page does with them is checked by what it shows (see the test of a page that
      // follows its selection).
      const selected = (got: ReadonlyArray<ReadonlyArray<unknown>>) =>
        [...new Set(got.filter((e) => e[0] === selection).map((e) => e[4]))].sort();
      expect(selected(watched.got)).toEqual(selected(plain.got));
      return { ...watched.result, got: watched.got, on: watched.on, plain: plain.on };
    });

  /** The first event of `type` the page got: where and, in ms since the epoch, when. */
  const first = (got: ReadonlyArray<ReadonlyArray<unknown>>, type: string) => {
    const event = got.find((e) => e[0] === type)!;
    return { x: event[1] as number, y: event[2] as number, at: event[3] as number };
  };
  /** Within 2 px of where the page got its press. */
  const expectPressedAt = (point: Point | undefined, at: { x: number; y: number }) => {
    expect(point).toBeDefined();
    expect(Math.abs(point!.x - at.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(point!.y - at.y)).toBeLessThanOrEqual(2);
  };

  it.live(
    'says where and when it clicked, typed and scrolled: the point the page got the click at',
    () =>
      Effect.gen(function* () {
        // A button below the fold, and a field.
        const { session, read, viewport } = yield* sessionOn(
          `<div style="height: 1500px"></div><label>Name <input id="n"></label>` +
            `<button style="width: 120px; height: 40px; margin-left: 200px">Save</button>` +
            `<input type="file" id="f" hidden>${GOT}`,
        );
        const fill = yield* session.page.fill({ label: 'Name' }, 'Ada');
        const clickCalled = yield* Clock.currentTimeMillis;
        const click = yield* session.page.click({ role: 'button', name: 'Save' });
        const got = yield* read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        expect(click.viewport).toEqual(viewport);
        // The point the page got its press at, scrolled into view by Playwright, in its button.
        const pressed = first(got, 'pointerdown');
        expectPressedAt(click.point, pressed);
        // In the middle of the button, scrolled into view; no box of its own.
        const box = yield* read<ReadonlyArray<number>>(
          `(() => { const r = document.querySelector('button').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`,
        );
        expect(click.point!.x).toBeCloseTo(box[0]! + box[2]! / 2, 0);
        expect(click.point!.y).toBeCloseTo(box[1]! + box[3]! / 2, 0);
        expect(click.target).toBeUndefined();
        expect(Math.abs(clickCalled + click.afterMs! - pressed.at)).toBeLessThan(50);
        // Typing, and files set on an input directly, reach the page as edits, which a page can
        // make trusted itself: nothing recorded.
        expect(fill).toEqual({});
        const upload = yield* session.page.upload({ css: '#f' }, [import.meta.filename]);
        expect(upload).toEqual({});
        const scrolled = yield* session.page.scroll({ _tag: 'end', to: 'top', frames: [] });
        expect(scrolled.point).toBeUndefined();
        expect(scrolled.afterMs).toBeGreaterThanOrEqual(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'leaves the page nothing to see: no global, no binding, and its own listeners in their order',
    () =>
      Effect.gen(function* () {
        const page =
          `<button style="width: 120px; height: 40px">Go</button><script>window.order = [];` +
          `for (const name of ['a', 'b', 'c']) addEventListener('pointerdown', () => order.push(name), true);` +
          `document.querySelector('button').addEventListener('pointerdown', () => order.push('target'));` +
          `addEventListener('pointerdown', () => order.push('bubble'));</script>`;
        const look = `[Object.getOwnPropertyNames(window).sort().join(), typeof __screwBugsInput, typeof getEventListeners]`;
        const { got, on, plain } = yield* unchanged(page, (on) =>
          Effect.gen(function* () {
            const result = yield* outcome(on.session.page.click({ role: 'button', name: 'Go' }));
            return {
              ...result,
              order: yield* on.read<ReadonlyArray<string>>('order'),
              look: yield* on.read<ReadonlyArray<string>>(look),
            };
          }),
        );
        expect(got.length).toBeGreaterThan(0);
        const watched = yield* on.read<ReadonlyArray<string>>(look);
        expect(watched).toEqual(yield* plain.read<ReadonlyArray<string>>(look));
        expect(watched[1]).toBe('undefined');
        expect(watched[2]).toBe('undefined');
        expect(yield* on.read<ReadonlyArray<string>>('order')).toEqual([
          'a',
          'b',
          'c',
          'target',
          'bubble',
        ]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records where the page got a click on a button that moved once an overlay went, and that its handler removed',
    () =>
      Effect.gen(function* () {
        // Enabled but covered; after 600 ms it moves and the overlay goes, and clicking removes it.
        const { trace, got } = yield* unchanged(
          `<button id="b" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 40px" ` +
            `onclick="this.remove()">Covered</button>` +
            `<div id="o" style="position: fixed; inset: 0; z-index: 1"></div>` +
            `<script>setTimeout(() => { b.style.left = '420px'; o.remove() }, 600)</script>`,
          (on) => outcome(on.session.page.click({ role: 'button', name: 'Covered' })),
        );
        const pressed = first(got, 'pointerdown');
        expect(pressed.x).toBeCloseTo(480, 0);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records where the page got a click whose handler scrolled the page',
    () =>
      Effect.gen(function* () {
        const { trace, got } = yield* unchanged(
          `<div style="height: 3000px"></div>` +
            `<button style="position: absolute; left: 100px; top: 400px; width: 120px; height: 40px" ` +
            `onclick="window.scrollTo(0, 200)">Scroll</button>`,
          (on) =>
            Effect.gen(function* () {
              const result = yield* outcome(
                on.session.page.click({ role: 'button', name: 'Scroll' }),
              );
              expect(yield* on.read<number>('scrollY')).toBe(200);
              return result;
            }),
        );
        const pressed = first(got, 'pointerdown');
        expect(pressed.y).toBeCloseTo(420, 0);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'times a click from when the page got the press, not from a pointerover handler that held it before',
    () =>
      Effect.gen(function* () {
        const hold = `const t = Date.now(); while (Date.now() - t < 1500);`;
        const { trace, got, called } = yield* unchanged(
          `<button style="width: 120px; height: 40px" ` +
            `onpointerover="if (!window.held) { window.held = true; ${hold} }">Hover</button>`,
          (on) =>
            Effect.gen(function* () {
              const called = yield* Clock.currentTimeMillis;
              const result = yield* outcome(
                on.session.page.click({ role: 'button', name: 'Hover' }),
              );
              return { ...result, called };
            }),
        );
        const pressed = first(got, 'pointerdown');
        // The press came after the hold.
        expect(pressed.at - called).toBeGreaterThanOrEqual(1_400);
        expect(Math.abs(called + trace.afterMs! - pressed.at)).toBeLessThan(50);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'never records a press Playwright stopped because something covered the button as it pressed',
    () =>
      Effect.gen(function* () {
        // The mouse coming over the button covers it at once; then it moves, uncovered.
        // Playwright's own check stops the press that lands on the cover before the page's
        // elements get it; the page's capture listeners on window, which run before that check,
        // still see it.
        const { trace, got, clicked } = yield* unchanged(
          `<button id="b" style="position: absolute; left: 100px; top: 100px; width: 120px; height: 40px" ` +
            `onclick="window.clicked = [event.clientX, event.clientY]">Shy</button>` +
            `<script>b.addEventListener('pointerover', () => { if (window.covered) return; window.covered = true;` +
            `const o = document.createElement('div'); o.style.cssText = 'position: fixed; inset: 0; z-index: 1';` +
            `document.body.append(o); setTimeout(() => { b.style.left = '420px'; o.remove() }, 300) })</script>`,
          (on) =>
            Effect.gen(function* () {
              const result = yield* outcome(on.session.page.click({ role: 'button', name: 'Shy' }));
              const clicked = yield* on.read<ReadonlyArray<number> | undefined>('window.clicked');
              return { ...result, clicked };
            }),
        );
        expect(first(got, 'pointerdown')).toMatchObject({ x: 160, y: 120 });
        // Only a press the button got is recorded, where it got it.
        if (clicked === undefined) expect(trace).toEqual({});
        else expectPressedAt(trace.point, { x: clicked[0]!, y: clicked[1]! });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'recording where it clicks never scrolls: a button that goes away when scrolled to early is still clicked',
    () =>
      Effect.gen(function* () {
        // Below the fold and disabled for a while; scrolling to it while it is disabled removes
        // it. Playwright scrolls only once it is enabled, so clicking it works.
        const { trace, got } = yield* unchanged(
          `<div style="height: 1500px"></div><button id="b" disabled>Go</button>` +
            `<script>addEventListener('scroll', () => { if (b.disabled) b.remove() });` +
            `setTimeout(() => { b.disabled = false }, 600)</script>`,
          (on) =>
            outcome(on.session.page.click({ role: 'button', name: 'Go' }, { timeoutMs: 5_000 })),
        );
        expect(trace).toHaveProperty('afterMs');
        expectPressedAt(trace.point, first(got, 'pointerdown'));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records where the page got a click on a button that moved while disabled',
    () =>
      Effect.gen(function* () {
        const { trace, got } = yield* unchanged(
          `<button id="b" disabled style="position: absolute; left: 20px; top: 50px; width: 120px; height: 40px">Move</button>` +
            `<script>setTimeout(() => { b.style.left = '420px'; b.disabled = false }, 500)</script>`,
          (on) => outcome(on.session.page.click({ role: 'button', name: 'Move' })),
        );
        const pressed = first(got, 'pointerdown');
        expect(pressed.x).toBeCloseTo(480, 0);
        expectPressedAt(trace.point, pressed);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'says a click, a fill or a key acted when the page got it, not once its slow handler was done',
    () =>
      Effect.gen(function* () {
        // Handlers that hold the page for 1.5 s.
        const hold = `const t = Date.now(); while (Date.now() - t < 1500);`;
        const { got, traces, called } = yield* unchanged(
          `<button style="width: 120px; height: 40px" disabled id="b" onclick="${hold}">Slow</button>` +
            `<label>Name <input id="n" oninput="${hold}"></label>` +
            `<script>setTimeout(() => { b.disabled = false }, 400);` +
            `addEventListener('keydown', () => { ${hold} })</script>`,
          (on) =>
            Effect.gen(function* () {
              const called = { click: yield* Clock.currentTimeMillis, fill: 0, press: 0 };
              const click = yield* on.session.page.click({ role: 'button', name: 'Slow' });
              called.fill = yield* Clock.currentTimeMillis;
              const fill = yield* on.session.page.fill({ label: 'Name' }, 'Ada');
              called.press = yield* Clock.currentTimeMillis;
              const press = yield* on.session.page.press('Enter');
              return { error: undefined, traces: { click, fill, press }, called };
            }),
        );
        // Each took more than the handler's 1.5 s, but acted near its start.
        expect(
          Math.abs(called.click + traces.click.afterMs! - first(got, 'pointerdown').at),
        ).toBeLessThan(50);
        // A fill is not timed at all (its edit is no proof it was the fill's).
        expect(traces.fill).toEqual({});
        expect(first(got, 'beforeinput').at - called.fill).toBeGreaterThanOrEqual(0);
        expect(
          Math.abs(called.press + traces.press.afterMs! - first(got, 'keydown').at),
        ).toBeLessThan(50);
        // The click waited for the button to be enabled first.
        expect(traces.click.afterMs).toBeGreaterThanOrEqual(350);
        expectPressedAt(traces.click.point, first(got, 'pointerdown'));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records the point Playwright clicks for turned, half-shown and closing buttons, and sends the page only that click',
    () =>
      Effect.gen(function* () {
        const { traces, got, on } = yield* unchanged(
          `<button style="position: absolute; left: 100px; top: 100px; width: 120px; height: 40px; transform: rotate(30deg) scale(1.5)">Turned</button>` +
            `<button style="position: fixed; right: -60px; top: 300px; width: 120px; height: 40px">Half</button>` +
            `<button style="position: absolute; left: 400px; top: 200px; width: 120px; height: 40px" onclick="this.remove()">Close</button>`,
          (on) =>
            Effect.gen(function* () {
              const traces = [];
              for (const name of ['Turned', 'Half', 'Close'])
                traces.push(yield* on.session.page.click({ role: 'button', name }));
              return { error: undefined, traces };
            }),
        );
        // One press and release each, and no other press or click.
        const pressing = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
        expect(got.map((e) => e[0]).filter((type) => pressing.includes(type as string))).toEqual(
          Array.from({ length: 3 }, () => [
            'pointerdown',
            'mousedown',
            'pointerup',
            'mouseup',
            'click',
          ]).flat(),
        );
        const presses = got.filter((e) => e[0] === 'pointerdown');
        traces.forEach((trace, i) => {
          expectPressedAt(trace.point, {
            x: presses[i]![1] as number,
            y: presses[i]![2] as number,
          });
          expect(trace.point!.x).toBeLessThanOrEqual(on.viewport.width);
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records no time or point for a click inside a frame, rather than a wrong one',
    () =>
      Effect.gen(function* () {
        const { trace, on } = yield* unchanged(
          `<iframe style="width: 400px; height: 200px; margin: 50px" ` +
            `srcdoc="<button onclick='parent.clicked = true'>Inside</button>"></iframe>`,
          (on) =>
            outcome(
              on.session.page.click({ frame: { css: 'iframe' }, role: 'button', name: 'Inside' }),
            ),
        );
        expect(yield* on.read<boolean>('window.clicked')).toBe(true);
        expect(trace).toEqual({});
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records a click that navigates, and clicks on the page it went to',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        // Where each page got its press, kept across the load.
        const keep = `<script>addEventListener('pointerdown', (e) => { sessionStorage.got = (sessionStorage.got || '') + e.clientX + ',' + e.clientY + ';' }, true)</script>`;
        const next = servedPage(
          `<button style="margin: 200px; width: 120px; height: 40px">Next</button>${keep}`,
        );
        const runs = [];
        for (const observed of [true, false]) {
          const on = yield* sessionOn(
            `<a href="${next}" style="display: block; margin: 100px; width: 100px">Onward</a>${keep}`,
            observed,
            browser,
          );
          const onward = yield* outcome(on.session.page.click({ role: 'link', name: 'Onward' }));
          yield* Effect.tryPromise(() => on.pw.waitForURL(next));
          const again = yield* outcome(on.session.page.click({ role: 'button', name: 'Next' }));
          const got = (yield* on.read<string>('sessionStorage.got'))
            .split(';')
            .filter(Boolean)
            .map((p) => p.split(',').map(Number));
          runs.push({ onward, again, got });
        }
        const [watched, plain] = runs as [(typeof runs)[0], (typeof runs)[0]];
        expect(watched.got).toEqual(plain.got);
        expect(watched.onward.error ?? watched.again.error).toBeUndefined();
        expect(plain.onward.error ?? plain.again.error).toBeUndefined();
        expect(watched.got).toHaveLength(2);
        // The page it went to is watched too.
        expectPressedAt(watched.onward.trace.point, {
          x: watched.got[0]![0]!,
          y: watched.got[0]![1]!,
        });
        expectPressedAt(watched.again.trace.point, {
          x: watched.got[1]![0]!,
          y: watched.got[1]![1]!,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'leaves dialogs a click opens to the run, as without recording',
    () =>
      Effect.gen(function* () {
        const { trace, on } = yield* unchanged(
          `<button onclick="window.answer = [alert('Hi'), confirm('Sure?')]">Ask</button>`,
          (on) => outcome(on.session.page.click({ role: 'button', name: 'Ask' })),
        );
        expect(trace.point).toBeDefined();
        expect(yield* on.read<ReadonlyArray<unknown>>('window.answer')).toEqual([undefined, false]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'reads nothing from the page while it dispatches input, so no transition the page set off and undid starts',
    () =>
      Effect.gen(function* () {
        // A width the page's own capture listener on the element sets and its bubble listener
        // undoes, in one task: unless something makes the browser bring its style up to date
        // between them, there is no transition, and no transition event.
        const grow = (node: string, type: string) =>
          `${node}.addEventListener('${type}', () => { b.style.width = '200px' }, true);` +
          `${node}.addEventListener('${type}', () => { b.style.width = '100px' });`;
        const { traces, got } = yield* unchanged(
          `<button id="b" style="width: 100px; height: 40px; transition: width 1s">Grow</button>` +
            `<script>${grow('b', 'pointerdown')}${grow('b', 'mousedown')}${grow('document.body', 'keydown')}</script>`,
          (on) =>
            Effect.gen(function* () {
              const click = yield* on.session.page.click({ role: 'button', name: 'Grow' });
              yield* Effect.tryPromise(() => on.pw.evaluate('document.activeElement.blur()'));
              const press = yield* on.session.page.press('a');
              // Long enough for a transition that started to be seen.
              yield* Effect.sleep('300 millis');
              return { error: undefined, traces: { click, press } };
            }),
        );
        expect(got.filter((e) => String(e[0]).startsWith('transition'))).toEqual([]);
        expectPressedAt(traces.click.point, first(got, 'pointerdown'));
        expect(traces.press.afterMs).toBeGreaterThanOrEqual(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'measures no visual viewport, which would start a transition the page set off and undid',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        // Right after each frame the page sets a width, and 4 ms later undoes it: no frame comes
        // between, so there is no transition unless something brings the style up to date then.
        const html =
          `<button id="b" style="width: 100px; height: 40px; transition: width 1s">Grow</button>` +
          `<script>window.runs = 0; window.started = 0; addEventListener('transitionrun', () => started++);` +
          `const until = Date.now() + 1500; const go = () => { if (Date.now() > until) return;` +
          ` requestAnimationFrame(() => setTimeout(() => { b.style.width = '200px'; runs++;` +
          ` setTimeout(() => { b.style.width = '100px'; go() }, 4) }, 0)) }; go()</script>`;
        // Each probe, called over and over from a CDP session of its own while the page runs.
        const probe = (call: (cdp: CDPSession, world: number) => Promise<unknown>) =>
          Effect.gen(function* () {
            const on = yield* sessionOn(html, false, browser);
            return yield* Effect.tryPromise(async () => {
              const cdp = await on.pw.context().newCDPSession(on.pw);
              const { frameTree } = await cdp.send('Page.getFrameTree');
              const { executionContextId: world } = await cdp.send('Page.createIsolatedWorld', {
                frameId: frameTree.frame.id,
                worldName: 'probe',
              });
              const end = Date.now() + 1400;
              while (Date.now() < end) await call(cdp, world);
              await cdp.detach();
              await on.pw.waitForTimeout(300);
              return on.pw.evaluate<[number, number]>('[runs, started]');
            });
          });
        const read = (expression: string) => (cdp: CDPSession, world: number) =>
          cdp.send('Runtime.evaluate', { expression, contextId: world });
        const metrics = yield* probe((cdp) => cdp.send('Page.getLayoutMetrics'));
        const offsets = yield* probe(read('visualViewport.offsetLeft + visualViewport.width'));
        // What `observeInput` reads besides the event's own fields.
        const observer = yield* probe(read('screenX + screenY + visualViewport.scale'));
        for (const [runs] of [metrics, offsets, observer]) expect(runs).toBeGreaterThan(30);
        // Most rounds start a transition when measured; when only the observer's reads run,
        // hardly any (a frame that comes late on a busy machine can start one on its own).
        expect(metrics[1]).toBeGreaterThan(metrics[0] / 2);
        expect(offsets[1]).toBeGreaterThan(offsets[0] / 2);
        expect(observer[1]).toBeLessThan(observer[0] / 10);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  /**
   * Where the pure magenta in a screenshot of the viewport is, at its middle, in CSS pixels of the
   * viewport Playwright set (what the video shows). Read by drawing the image in a page of its own.
   */
  const magentaIn = (browser: Chromium, png: Buffer) =>
    Effect.acquireUseRelease(
      Effect.tryPromise(() => browser.newPage()),
      (reader) =>
        Effect.tryPromise(() =>
          reader.evaluate<{ x: number; y: number } | null>(
            `(async (src) => {
              const image = new Image();
              image.src = src;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.width;
              canvas.height = image.height;
              const context = canvas.getContext('2d');
              context.drawImage(image, 0, 0);
              const { data } = context.getImageData(0, 0, image.width, image.height);
              let sx = 0, sy = 0, n = 0;
              for (let i = 0; i < data.length; i += 4)
                if (data[i] > 230 && data[i + 1] < 25 && data[i + 2] > 230) {
                  const p = i / 4;
                  sx += p % image.width;
                  sy += Math.floor(p / image.width);
                  n++;
                }
              return n === 0 ? null : { x: sx / n + 0.5, y: sy / n + 0.5 };
            })(${JSON.stringify(`data:image/png;base64,${png.toString('base64')}`)})`,
          ),
        ),
      (reader) => Effect.tryPromise(() => reader.close()).pipe(Effect.ignore),
    );

  it.live(
    'puts a press on a phone where the video shows it, whatever the page is laid out and zoomed to',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        // Chrome's and Edge's headless mode put a phone's press on the screen where it cannot be
        // placed (see `framePoint`): there, every press records no point.
        const atOrigin = yield* widgetAtOrigin(browser);
        const frame = devices[MOBILE_DEVICE]!.viewport;
        const button = (style: string) =>
          `<style>body { margin: 0 }</style><button id="b" style="position: absolute; ${style}; border: 0; outline: none; background: #f0f; color: #f0f">Go</button>`;
        // The visual viewport each page ends up with: offset, width and scale, as CDP gives it.
        const layout = (on: On) =>
          Effect.tryPromise(async () => {
            const cdp = await on.pw.context().newCDPSession(on.pw);
            const { cssVisualViewport: v } = await cdp.send('Page.getLayoutMetrics');
            await cdp.detach();
            return v;
          });
        const cases = [
          {
            name: 'no viewport meta tag: laid out 980 wide',
            html: `<div style="width: 980px; height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
            width: 980,
            scale: 402 / 980,
          },
          {
            name: 'a viewport meta tag at scale 1',
            html: `<meta name="viewport" content="width=device-width, initial-scale=1"><div style="height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
            width: 402,
            scale: 1,
          },
          {
            name: 'zoomed in twice by the page',
            html: `<meta name="viewport" content="width=device-width, initial-scale=2"><div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
            width: 201,
            scale: 2,
          },
          {
            name: 'zoomed in twice by the browser',
            html: `<meta name="viewport" content="width=device-width, initial-scale=1"><div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
            zoom: true,
            width: 201,
            scale: 2,
          },
        ];
        for (const c of cases) {
          const on = yield* sessionOn(c.html, true, browser, 'mobile');
          if (c.zoom === true)
            yield* Effect.tryPromise(async () => {
              const cdp = await on.pw.context().newCDPSession(on.pw);
              await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
              await cdp.detach();
            });
          const click = yield* on.session.page.click({ css: '#b' });
          const visual = yield* layout(on);
          expect(visual.clientWidth, c.name).toBeCloseTo(c.width, 0);
          expect(visual.scale, c.name).toBeCloseTo(c.scale, 2);
          // The point is in the frame the video shows: the viewport Playwright set.
          expect(click.viewport, c.name).toEqual(frame);
          const shot = yield* Effect.tryPromise(() => on.pw.screenshot({ scale: 'css' }));
          const shown = yield* magentaIn(browser, shot);
          expect(shown, c.name).not.toBeNull();
          if (!atOrigin) {
            expect(click.point, c.name).toBeUndefined();
            continue;
          }
          expect(click.point, c.name).toBeDefined();
          expect(Math.abs(click.point!.x - shown!.x), c.name).toBeLessThanOrEqual(2);
          expect(Math.abs(click.point!.y - shown!.y), c.name).toBeLessThanOrEqual(2);
        }

        // Zoomed in twice and the visual viewport moved: the page marks where it got the press,
        // at the point in the document, and that is where the press shows. (Playwright itself
        // presses off the middle of what it clicks once the visual viewport has moved, and
        // cannot click a smaller element at all: its own point is not where the press shows.)
        const on = yield* sessionOn(
          `<meta name="viewport" content="width=device-width, initial-scale=2"><style>body { margin: 0 }</style>` +
            `<button id="b" style="display: block; width: 402px; height: 400px; border: 0; outline: none; background: #ddd">Go</button>` +
            `<div style="height: 2000px"></div>` +
            `<script>addEventListener('pointerdown', (e) => { const m = document.createElement('i');` +
            ` m.style.cssText = 'position: absolute; width: 6px; height: 6px; background: #f0f; pointer-events: none; left: ' + (e.pageX - 3) + 'px; top: ' + (e.pageY - 3) + 'px';` +
            ` document.body.append(m) })</script>`,
          true,
          browser,
          'mobile',
        );
        yield* Effect.tryPromise(async () => {
          await on.pw.mouse.move(100, 100);
          await on.pw.mouse.wheel(60, 40);
        });
        yield* Effect.sleep('300 millis');
        const moved = yield* layout(on);
        expect(moved.offsetX).toBeGreaterThan(0);
        expect(moved.offsetY).toBeGreaterThan(0);
        const click = yield* on.session.page.click({ css: '#b' });
        const visual = yield* layout(on);
        expect(visual.offsetX).toBeGreaterThan(0);
        expect(visual.scale).toBeCloseTo(2, 2);
        const shown = yield* magentaIn(
          browser,
          yield* Effect.tryPromise(() => on.pw.screenshot({ scale: 'css' })),
        );
        expect(shown).not.toBeNull();
        if (!atOrigin) {
          expect(click.point).toBeUndefined();
          return;
        }
        expect(click.point).toBeDefined();
        expect(Math.abs(click.point!.x - shown!.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(click.point!.y - shown!.y)).toBeLessThanOrEqual(2);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    90_000,
  );

  /** Where the pure magenta in an image is, as a box in its pixels; null when there is none. */
  const magentaBoxIn = (browser: Chromium, png: Uint8Array) =>
    Effect.acquireUseRelease(
      Effect.tryPromise(() => browser.newPage()),
      (reader) =>
        Effect.tryPromise(() =>
          reader.evaluate<{ x: number; y: number; width: number; height: number } | null>(
            `(async (src) => {
              const image = new Image();
              image.src = src;
              await image.decode();
              const canvas = document.createElement('canvas');
              canvas.width = image.width;
              canvas.height = image.height;
              const context = canvas.getContext('2d');
              context.drawImage(image, 0, 0);
              const { data } = context.getImageData(0, 0, image.width, image.height);
              let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
              for (let i = 0; i < data.length; i += 4)
                if (data[i] > 230 && data[i + 1] < 25 && data[i + 2] > 230) {
                  const p = i / 4, x = p % image.width, y = Math.floor(p / image.width);
                  left = Math.min(left, x); top = Math.min(top, y);
                  right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
                }
              return right < 0 ? null : { x: left, y: top, width: right - left, height: bottom - top };
            })(${JSON.stringify(`data:image/png;base64,${Buffer.from(png).toString('base64')}`)})`,
          ),
        ),
      (reader) => Effect.tryPromise(() => reader.close()).pipe(Effect.ignore),
    );

  /** Each side of `box` within `px` of `shown`'s, both scaled down by `scale` first. */
  const near = (
    box: { x: number; y: number; width: number; height: number } | undefined,
    shown: { x: number; y: number; width: number; height: number } | null,
    scale: number,
    what: string,
    px = 2,
  ) => {
    expect(shown, what).not.toBeNull();
    expect(box, what).toBeDefined();
    const sides = (b: { x: number; y: number; width: number; height: number }) =>
      [b.x, b.y, b.x + b.width, b.y + b.height].map((n) => n / scale);
    const [got, want] = [sides(box!), sides(shown!)];
    for (const [i, n] of got.entries())
      expect(Math.abs(n - want[i]!), `${what}: ${got} against ${want}`).toBeLessThanOrEqual(px);
  };

  it.live(
    'puts boxes on a phone where the screenshot shows their element, whatever the page is laid out and zoomed to',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fs = yield* FileSystem.FileSystem;
        const root = yield* tempRoot;
        const browser = yield* launched;
        const button = (style: string) =>
          `<style>body { margin: 0 }</style><button id="b" style="position: absolute; ${style}; border: 0; outline: none; background: #f0f; color: #f0f">Go</button>`;
        const meta = (scale: number) =>
          `<meta name="viewport" content="width=device-width, initial-scale=${scale}">`;
        const cases: ReadonlyArray<{
          name: string;
          html: string;
          zoom?: boolean;
          wheel?: boolean;
          scrolled?: boolean;
          frame?: boolean;
        }> = [
          {
            name: 'no viewport meta tag: laid out 980 wide',
            html: `<div style="width: 980px; height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
          },
          {
            name: 'no viewport meta tag, scrolled to an element far down',
            html: `<div style="width: 980px; height: 4000px"></div>${button('left: 610px; top: 2605px; width: 80px; height: 40px')}`,
            scrolled: true,
          },
          {
            name: 'a viewport meta tag at scale 1',
            html: `${meta(1)}<div style="height: 2000px"></div>${button('left: 210px; top: 205px; width: 80px; height: 40px')}`,
          },
          {
            name: 'zoomed in twice by the page',
            html: `${meta(2)}<div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
          },
          {
            name: 'zoomed in twice by the browser',
            html: `${meta(1)}<div style="height: 2000px"></div>${button('left: 60px; top: 60px; width: 80px; height: 40px')}`,
            zoom: true,
          },
          {
            name: 'zoomed in twice, the visual viewport moved',
            html: `${meta(2)}<div style="width: 600px; height: 2000px"></div>${button('left: 100px; top: 100px; width: 80px; height: 40px')}`,
            wheel: true,
          },
          {
            name: 'in a frame, on a page laid out 980 wide',
            html:
              `<style>body { margin: 0 }</style><div style="width: 980px; height: 2000px"></div>` +
              `<iframe style="position: absolute; left: 300px; top: 300px; width: 400px; height: 300px; border: 0" srcdoc="${button(
                'left: 50px; top: 60px; width: 80px; height: 40px',
              ).replace(/"/g, '&quot;')}"></iframe>`,
            frame: true,
          },
        ];
        for (const [n, c] of cases.entries()) {
          const on = yield* sessionOn(c.html, true, browser, 'mobile');
          if (c.zoom === true)
            yield* Effect.tryPromise(async () => {
              const cdp = await on.pw.context().newCDPSession(on.pw);
              await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
              await cdp.detach();
            });
          if (c.wheel === true) {
            yield* Effect.tryPromise(async () => {
              await on.pw.mouse.move(100, 100);
              await on.pw.mouse.wheel(60, 40);
            });
            yield* Effect.sleep('300 millis');
            const moved = yield* on.read<[number, number]>(
              '[visualViewport.offsetLeft, visualViewport.offsetTop]',
            );
            expect(moved[0], c.name).toBeGreaterThan(0);
            expect(moved[1], c.name).toBeGreaterThan(0);
          }
          const target = c.frame === true ? { css: '#b', frame: { css: 'iframe' } } : { css: '#b' };
          if (c.scrolled === true) {
            // The scroll step's own box: where the element showed once scrolled to.
            const scrolled = yield* on.session.page.scroll({ _tag: 'target', target });
            const shown = yield* magentaBoxIn(
              browser,
              yield* Effect.tryPromise(() => on.pw.screenshot({ scale: 'css' })),
            );
            near(scrolled.target, shown, 1, `${c.name}: the scroll's box`);
            expect(scrolled.scale, c.name).toBeCloseTo(402 / 980, 3);
          }
          const file = path.join(root, `${n}.png`);
          const shot = yield* on.session.page.screenshot(file, { fullPage: false, target });
          const shown = yield* magentaBoxIn(browser, yield* fs.readFile(file));
          expect(shot.visual, c.name).toBeDefined();
          // The step's box, and the element as a highlight finds it, where the image shows it.
          near(shot.target, shown, shot.scale, `${c.name}: the step's box`);
          const named = shot.candidates.find(
            (candidate) =>
              candidate.id === 'b' && (candidate.frame !== undefined) === (c.frame === true),
          );
          near(named?.box, shown, shot.scale, `${c.name}: the element's saved box`);
        }

        // A full-page screenshot shows the layout itself: boxes as they are in it.
        const wide = yield* sessionOn(
          `<div style="width: 980px; height: 2000px"></div>${button('left: 210px; top: 1205px; width: 80px; height: 40px')}`,
          true,
          browser,
          'mobile',
        );
        const whole = path.join(root, 'whole.png');
        const full = yield* wide.session.page.screenshot(whole, {
          fullPage: true,
          target: { css: '#b' },
        });
        expect(full.visual).toBeDefined();
        near(
          full.target,
          yield* magentaBoxIn(browser, yield* fs.readFile(whole)),
          full.scale,
          'full page',
        );
        // Zoomed in, a full-page screenshot's boxes cannot be told for sure: none is placed.
        const zoomed = yield* sessionOn(
          `${meta(2)}<div style="height: 2000px"></div>${button('left: 60px; top: 1060px; width: 80px; height: 40px')}`,
          true,
          browser,
          'mobile',
        );
        const unsure = yield* zoomed.session.page.screenshot(path.join(root, 'zoomed.png'), {
          fullPage: true,
          target: { css: '#b' },
        });
        expect(unsure.visual).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    120_000,
  );

  it.live(
    'sees text in a clipped frame on a phone zoomed in and moved, and none where it is cut away',
    () =>
      Effect.gen(function* () {
        const browser = yield* launched;
        /**
         * A frame saying FORBIDDEN in a 150×150 box that clips it, at 300,100 in the layout; with
         * `away`, the frame sits past the box's right edge, so the box cuts all of it away.
         */
        const page = (scale: number | undefined, away: boolean) =>
          (scale === undefined
            ? ''
            : `<meta name="viewport" content="width=device-width, initial-scale=${scale}">`) +
          `<style>html, body { margin: 0; overflow-x: hidden }</style><p>Welcome</p><div style="height: 2000px"></div>` +
          `<div style="position: absolute; left: 300px; top: 100px; width: 150px; height: 150px; overflow: hidden">` +
          `<iframe style="${away ? 'margin-left: 200px; ' : ''}width: 150px; height: 150px; border: 0" srcdoc="<p style='margin: 0'>FORBIDDEN</p>"></iframe></div>`;
        const watch = (on: On) =>
          on.session.page.watchText('FORBIDDEN', { frames: [] }, 400, { timeoutMs: 2_000 });
        /** Moves the phone's visual viewport 150 along, by a wheel, as a person's swipe would. */
        const panned = (on: On) =>
          Effect.gen(function* () {
            yield* Effect.tryPromise(async () => {
              await on.pw.mouse.move(100, 100);
              await on.pw.mouse.wheel(300, 0);
            });
            yield* Effect.sleep('300 millis');
            const at = yield* on.read<[number, number, number]>(
              '[visualViewport.scale, visualViewport.offsetLeft, scrollX]',
            );
            // The visual viewport moved in the layout, which itself did not.
            expect(at).toEqual([2, 150, 0]);
          });

        // On a phone zoomed in twice and moved 150 along, the frame shows: never absent.
        const zoomed = yield* sessionOn(page(2, false), true, browser, 'mobile');
        yield* panned(zoomed);
        const seen = yield* watch(zoomed);
        expect(seen).toEqual({
          _tag: 'shown',
          seen: { as: 'text', value: 'FORBIDDEN', frames: [{ css: 'iframe' }] },
        });
        // Cut away by the box, it is absent there too.
        const cut = yield* sessionOn(page(2, true), true, browser, 'mobile');
        yield* panned(cut);
        expect(yield* watch(cut)).toEqual({ _tag: 'absent' });
        // Not zoomed, as before: shown where it shows, absent where it is cut away.
        const plain = yield* sessionOn(page(undefined, false), true, browser);
        expect((yield* watch(plain))._tag).toBe('shown');
        const plainCut = yield* sessionOn(page(undefined, true), true, browser);
        expect(yield* watch(plainCut)).toEqual({ _tag: 'absent' });
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'records a desktop press in a browser with windows of its own, and no phone press there',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. Chrome's headless mode, else Chromium's: both
        // lay their windows out as headed, with the browser's toolbar above the page.
        const windowed = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium
              .launch({ channel: 'chrome' })
              .catch(() => chromium.launch({ channel: 'chromium' })),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        expect(yield* widgetAtOrigin(windowed)).toBe(false);
        const html = `<button style="width: 120px; height: 40px; margin: 300px 0 0 200px">Save</button>${GOT}`;
        const desktop = yield* sessionOn(html, true, windowed);
        const click = yield* desktop.session.page.click({ role: 'button', name: 'Save' });
        const got = yield* desktop.read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        expectPressedAt(click.point, first(got, 'pointerdown'));
        expect(click.viewport).toEqual(desktop.viewport);
        // A phone: its time, and no point.
        const phone = yield* sessionOn(html, true, windowed, 'mobile');
        const tap = yield* phone.session.page.click({ role: 'button', name: 'Save' });
        const tapped = yield* phone.read<ReadonlyArray<ReadonlyArray<unknown>>>('got');
        expect(first(tapped, 'pointerdown')).toBeDefined();
        expect(tap.point).toBeUndefined();
        expect(tap.afterMs).toBeGreaterThanOrEqual(0);
        expect(tap.viewport).toEqual(phone.viewport);
        // Chromium's headless shell, where it is installed, draws at the screen's origin.
        const shell = yield* Effect.option(
          Effect.acquireRelease(
            Effect.tryPromise(() => chromium.launch()),
            (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
          ),
        );
        if (Option.isSome(shell)) expect(yield* widgetAtOrigin(shell.value)).toBe(true);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live.skipIf(display === undefined)(
    'records no point in a real headed browser on a phone zoomed in and moved',
    () =>
      Effect.gen(function* () {
        // Boundary: Playwright's API is promises. A window of its own, on the display there is.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium
              .launch({ channel: 'chrome', headless: false })
              .catch(() => chromium.launch({ headless: false })),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const on = yield* sessionOn(
          `<meta name="viewport" content="width=device-width, initial-scale=2">` +
            `<style>body { margin: 0 }</style><div style="height: 2000px"></div>` +
            `<button style="position: absolute; left: 100px; top: 200px; width: 200px; height: 400px">Save</button>`,
          true,
          browser,
          'mobile',
        );
        yield* Effect.tryPromise(async () => {
          await on.pw.mouse.move(100, 100);
          await on.pw.mouse.wheel(30, 100);
        });
        yield* Effect.sleep('300 millis');
        const click = yield* on.session.page.click({ role: 'button', name: 'Save' });
        expect(click.point).toBeUndefined();
        expect(click.afterMs).toBeGreaterThanOrEqual(0);
      }).pipe(Effect.scoped),
    60_000,
  );

  it.live(
    'leaves a page that follows its selection where it would be without recording',
    () =>
      Effect.gen(function* () {
        // The page shows where the selection is as it changes, and enables Save only while some
        // of the name is selected; Save says what was selected then.
        const { traces, on, plain } = yield* unchanged(
          `<label>Name <input id="n"></label><button id="s" disabled>Save</button>` +
            `<output id="o"></output><p id="d"></p>` +
            `<script>document.addEventListener('selectionchange', () => {` +
            ` const f = document.activeElement;` +
            ` o.textContent = f.id + ' ' + (f === n ? n.selectionStart + '-' + n.selectionEnd : '');` +
            ` if (f === n) s.disabled = n.selectionStart === n.selectionEnd });` +
            `s.addEventListener('click', () => { d.textContent = 'Saved ' + n.value.slice(n.selectionStart, n.selectionEnd) })</script>`,
          (on) =>
            Effect.gen(function* () {
              const into = yield* on.session.page.click({ css: '#n' });
              yield* on.session.page.fill({ label: 'Name' }, 'Ada');
              const select = yield* on.session.page.press('Shift+ArrowLeft');
              const save = yield* on.session.page.click({ role: 'button', name: 'Save' });
              return { error: undefined, traces: { into, select, save } };
            }),
        );
        const shown = (of: On) =>
          of.read<ReadonlyArray<unknown>>(`[o.textContent, d.textContent, s.disabled]`);
        const watched = yield* shown(on);
        // Focus going to Save moves no selection, so the field's shows last.
        expect(watched).toEqual(['n 2-3', 'Saved a', false]);
        expect(watched).toEqual(yield* shown(plain));
        expect(traces.into.point).toBeDefined();
        expect(traces.select.afterMs).toBeGreaterThanOrEqual(0);
        expect(traces.save.point).toBeDefined();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'records nothing for a fill, rather than an edit the page made itself while the fill waited',
    () =>
      Effect.gen(function* () {
        // The field is disabled until 700 ms; at 150 ms the page types into another one itself,
        // which Chromium sends as trusted `beforeinput` and `input` events.
        const { trace, got, on } = yield* unchanged(
          `<label>Name <input id="n" disabled></label><label>Other <input id="o"></label>` +
            `<script>setTimeout(() => { o.focus(); document.execCommand('insertText', false, 'unrelated') }, 150);` +
            `setTimeout(() => { n.disabled = false }, 700)</script>`,
          (on) => outcome(on.session.page.fill({ label: 'Name' }, 'Ada')),
        );
        // The page's own edit came, and the fill worked, but nothing is recorded for it.
        expect(got.some((e) => e[0] === 'input' && e[4] === 'input#o')).toBe(true);
        expect(yield* on.read<ReadonlyArray<string>>('[n.value, o.value]')).toEqual([
          'Ada',
          'unrelated',
        ]);
        expect(trace).toEqual({});
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'takes a click only from its own press, not from what the page did meanwhile',
    () =>
      Effect.gen(function* () {
        // While the button is disabled, the page clicks, submits, activates a label, types and
        // dispatches a press of its own; none of it is a trusted mouse press.
        const { trace, got, called } = yield* unchanged(
          `<form id="f" onsubmit="event.preventDefault()"><button id="s">Send</button></form>` +
            `<label for="c">Check</label><input type="checkbox" id="c"><input id="o">` +
            `<button id="b" disabled style="position: absolute; left: 300px; top: 200px; width: 120px; height: 40px">Late</button>` +
            `<script>setTimeout(() => { s.click(); f.requestSubmit(); document.querySelector('label').click();` +
            `o.focus(); document.execCommand('insertText', false, 'x');` +
            `o.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5 }));` +
            `o.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' })) }, 150);` +
            `setTimeout(() => { b.disabled = false }, 700)</script>`,
          (on) =>
            Effect.gen(function* () {
              const called = yield* Clock.currentTimeMillis;
              const result = yield* outcome(
                on.session.page.click({ role: 'button', name: 'Late' }),
              );
              return { ...result, called };
            }),
        );
        const pressed = got.find((e) => e[0] === 'pointerdown' && e[4] === 'button#b')!;
        expect(got.some((e) => e[0] === 'click' && e[4] === 'button#s')).toBe(true);
        expect(trace.afterMs).toBeGreaterThanOrEqual(600);
        expect(Math.abs(called + trace.afterMs! - (pressed[3] as number))).toBeLessThan(50);
        expectPressedAt(trace.point, { x: pressed[1] as number, y: pressed[2] as number });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'drops non-finite numbers a page gives from what a screenshot saves',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const root = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        const session = yield* newSession(browser, 'desktop', undefined);
        yield* session.page.goto(url);
        const [pw] = browser.contexts()[0]!.pages();
        // A frame whose element says it is Infinity wide: left out of the shot, and counted.
        yield* Effect.tryPromise(() =>
          pw!.setContent(
            `<p>Page</p><iframe class="f" srcdoc="<p>Inside</p>" style="width: 300px; height: 150px"></iframe>` +
              "<script>Object.defineProperty(document.querySelector('iframe'), 'offsetWidth', { get: () => Infinity });</script>",
          ),
        );
        const framed = yield* session.page.screenshot(path.join(root, 'a.png'), {
          fullPage: false,
        });
        expect(framed.frames).toBeUndefined();
        expect(framed.framesUnread).toBe(1);
        expect(framed.candidates.some((c) => c.text === 'Page')).toBe(true);
        // A page whose pixel ratio is Infinity: its state is dropped, the screenshot still taken.
        yield* Effect.tryPromise(() =>
          pw!.setContent(
            '<p>Page</p>' +
              "<script>Object.defineProperty(window, 'devicePixelRatio', { get: () => Infinity });</script>",
          ),
        );
        const scaled = yield* session.page.screenshot(path.join(root, 'b.png'), {
          fullPage: false,
        });
        expect(scaled.candidates).toEqual([]);
        expect(scaled.scale).toBe(1);
        expect(scaled.width).toBeGreaterThan(0);
        // Boxes and sizes: never NaN or ±Infinity, never negative sizes.
        for (const box of [
          { x: 0, y: 0, width: Number.NaN, height: 1 },
          { x: Number.POSITIVE_INFINITY, y: 0, width: 1, height: 1 },
          { x: 0, y: 0, width: -1, height: 1 },
        ])
          expect(Schema.decodeUnknownExit(ContentBox)(box)._tag).toBe('Failure');
        expect(
          Schema.decodeUnknownExit(ContentBox)({ x: -5, y: 0, width: 1, height: 1 })._tag,
        ).toBe('Success');
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  /**
   * A real video of a 320 × 200 page, `ms` long, for the walkthrough's player. The page keeps
   * painting: Playwright writes frames only as the page paints, and when its encoder starts late
   * (as under load) it pads the last frame by just 1 s, so a page that stops painting can give a
   * video of about 1 s however long it was open.
   */
  const recorded = (browser: Chromium, dir: string, ms: number) =>
    // Boundary: Playwright's API is promises.
    Effect.tryPromise(async () => {
      const context = await browser.newContext({
        recordVideo: { dir, size: { width: 320, height: 200 } },
        viewport: { width: 320, height: 200 },
      });
      const page = await context.newPage();
      await page.setContent(
        `<p id="t">Fixture</p><script>(function tick() {` +
          `t.textContent = 'Fixture ' + Math.round(performance.now()); requestAnimationFrame(tick) })()</script>`,
      );
      await page.waitForTimeout(ms);
      await context.close();
      return page.video()!.path();
    });

  it.live(
    'walkthrough: a session video that does not load keeps the others playing',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // A real, short video for sessions 2 and 4; sessions 1 and 3 are not videos at all.
        const video = yield* fs.readFile(yield* recorded(browser, path.join(dir, 'raw'), 1200));
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        for (const n of [1, 3])
          yield* fs.writeFileString(path.join(dir, 'video', `session-${n}.webm`), 'not a video');
        for (const n of [2, 4])
          yield* fs.writeFile(path.join(dir, 'video', `session-${n}.webm`), video);
        const sessions = [1, 2, 3, 4];
        const job: JobRecord = {
          jobId: '20261103-101500-ab12' as never,
          createdAt: '2026-11-03T10:15:00.000Z',
          spec: {
            version: 1,
            url,
            cases: sessions.map((n) => ({
              id: `s${n}`,
              title: `Session ${n}`,
              steps: [{ action: 'expectText' as const, text: 'Fixture' }],
            })),
          },
        };
        const ledger: CaseLedger = {
          jobId: job.jobId,
          state: 'finished',
          sessions: sessions.map((n) => ({
            number: n,
            startedAt: '2026-11-03T10:15:01.000Z',
            video: `video/session-${n}.webm`,
          })),
          cases: sessions.map((n) => ({
            id: `s${n}`,
            title: `Session ${n}`,
            status: 'passed' as const,
            session: n,
            startMs: 100,
            endMs: 900,
            steps: [
              { index: 0, startMs: 100, endMs: 400 },
              { index: 1, startMs: 500, endMs: 900 },
            ],
            evidence: [],
          })),
        };
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(file, renderWalkthrough(reportBundleOf(job, ledger)));

        // (Page code as text: the project has no DOM types.)
        const state = `(() => {
          const v = document.getElementById('wt-video');
          const note = document.getElementById('wt-unloaded');
          return {
            session: v.dataset.session,
            broken: v.closest('.wt-player').classList.contains('broken'),
            note: note.hidden ? null : note.querySelector('a').getAttribute('href'),
            time: v.currentTime,
            href: location.href,
          };
        })()`;
        interface State {
          readonly session: string;
          readonly broken: boolean;
          readonly note: string | null;
          readonly time: number;
          readonly href: string;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage();
          await page.goto(`file://${file}`);
          // Polled with `evaluate`: `waitForFunction` with text runs `eval`, which the CSP blocks.
          // At most 10 s each, then it fails saying where the player was.
          const until = async (check: (s: State) => boolean) => {
            const deadline = performance.now() + 10_000;
            for (;;) {
              const now = await page.evaluate<State>(state);
              if (check(now)) return now;
              if (performance.now() > deadline)
                throw new Error(`The player did not get there within 10 s: ${JSON.stringify(now)}`);
              await page.waitForTimeout(50);
            }
          };
          const pill = (n: number) => page.locator(`a.wt-pill[data-s="${n}"][data-t="0.5"]`);
          const first = await until((s) => s.broken);
          await pill(2).click();
          const second = await until((s) => s.session === '2' && !s.broken && s.time >= 0.5);
          await pill(1).click();
          const backToBroken = await until((s) => s.broken);
          await pill(2).click();
          const again = await until((s) => s.session === '2' && !s.broken);
          // Session 2 plays to its end; session 3 does not load, so the player goes on to 4.
          const ended = await until((s) => s.session === '4' && !s.broken && s.time > 0);
          return { first, second, backToBroken, again, ended };
        });
        const href = `file://${file}`;
        expect(result.first).toMatchObject({ session: '1', note: 'video/session-1.webm', href });
        expect(result.second).toMatchObject({ note: null, href });
        expect(result.backToBroken).toMatchObject({ note: 'video/session-1.webm', href });
        expect(result.again).toMatchObject({ note: null, href });
        expect(result.ended).toMatchObject({ note: null, href });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );

  it.live(
    'walkthrough: draws the cursor, clicks and labels at whatever time the player is at',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* tempRoot;
        // Boundary: Playwright's API is promises. The installed Chrome, else Playwright's own.
        const browser = yield* Effect.acquireRelease(
          Effect.tryPromise(() =>
            chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch()),
          ),
          (browser) => Effect.tryPromise(() => browser.close()).pipe(Effect.ignore),
        );
        // A real video of a 320 × 200 viewport, a little over 3 s long.
        const video = yield* recorded(browser, path.join(dir, 'raw'), 3300);
        yield* fs.makeDirectory(path.join(dir, 'video'), { recursive: true });
        yield* fs.copyFile(video, path.join(dir, 'video', 'session-1.webm'));
        const viewport = { width: 320, height: 200 };
        const job: JobRecord = {
          jobId: '20261103-101500-ab12' as never,
          createdAt: '2026-11-03T10:15:00.000Z',
          spec: {
            version: 1,
            url,
            cases: [
              {
                id: 'c',
                title: 'Clicks and typing',
                steps: [
                  { action: 'click', target: { role: 'button', name: 'One' } },
                  { action: 'click', target: { role: 'button', name: 'Two' } },
                  { action: 'fill', target: { label: 'Name' }, value: 'Ada' },
                ],
              },
            ],
          },
        };
        const ledger: CaseLedger = {
          jobId: job.jobId,
          state: 'finished',
          sessions: [
            { number: 1, startedAt: '2026-11-03T10:15:01.000Z', video: 'video/session-1.webm' },
          ],
          cases: [
            {
              id: 'c',
              title: 'Clicks and typing',
              status: 'passed',
              session: 1,
              startMs: 0,
              endMs: 3000,
              steps: [
                {
                  index: 1,
                  startMs: 100,
                  endMs: 1100,
                  action: { kind: 'click', atMs: 1000, point: { x: 80, y: 100 }, viewport },
                },
                {
                  index: 2,
                  startMs: 1100,
                  endMs: 2100,
                  action: { kind: 'click', atMs: 2000, point: { x: 240, y: 100 }, viewport },
                },
                {
                  index: 3,
                  startMs: 2100,
                  endMs: 2800,
                  // A fill records no time or element: its ring is the step's box.
                  action: { kind: 'fill' },
                },
              ],
              evidence: ['evidence/01/01-step3-fill.png'],
              shots: [
                {
                  id: '01-01',
                  path: 'evidence/01/01-step3-fill.png',
                  name: 'step3-fill',
                  kind: 'step',
                  step: 3,
                  fullPage: false,
                  width: 320,
                  height: 200,
                  target: { x: 32, y: 20, width: 160, height: 20 },
                  targetAtMs: 2400,
                  atMs: 2600,
                },
              ],
            },
          ],
        };
        const file = path.join(dir, 'walkthrough.html');
        yield* fs.writeFileString(file, renderWalkthrough(reportBundleOf(job, ledger)));

        // Where things are, as shares of the video's picture: it is letterboxed in its element.
        // (Page code as text: the project has no DOM types.)
        const state = `(() => {
          const v = document.getElementById('wt-video');
          const r = v.getBoundingClientRect();
          const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
          const fx = r.left + (r.width - v.videoWidth * s) / 2, fy = r.top + (r.height - v.videoHeight * s) / 2;
          const share = (e, dx, dy) => {
            if (e.hidden) return null;
            const b = e.getBoundingClientRect();
            return [(b.left + dx(b) - fx) / (v.videoWidth * s), (b.top + dy(b) - fy) / (v.videoHeight * s)];
          };
          const ring = document.getElementById('wt-ring');
          const ripple = document.getElementById('wt-ripple');
          const act = document.getElementById('wt-act');
          return {
            time: v.currentTime,
            seeking: v.seeking,
            ready: v.readyState,
            letterboxed: Math.round(r.width - v.videoWidth * s) > 0,
            cursor: share(document.getElementById('wt-cursor'), () => 3, () => 2),
            ripple: share(ripple, (b) => b.width / 2, (b) => b.height / 2),
            ring: share(ring, () => 0, () => 0),
            label: act.hidden ? null : act.textContent,
            toggle: !document.getElementById('wt-cursor-toggle').hidden,
            on: document.getElementById('wt-cursor-on').checked,
          };
        })()`;
        interface State {
          readonly time: number;
          readonly seeking: boolean;
          readonly ready: number;
          readonly letterboxed: boolean;
          readonly cursor: [number, number] | null;
          readonly ripple: [number, number] | null;
          readonly ring: [number, number] | null;
          readonly label: string | null;
          readonly toggle: boolean;
          readonly on: boolean;
        }
        const result = yield* Effect.tryPromise(async () => {
          const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
          await page.goto(`file://${file}`);
          // Waited for in the page, at most 5 s, failing with where the video was. (Not with
          // `waitForFunction`: given text, it runs `eval`, which the CSP blocks.)
          const inPage = <A>(wait: string, then: string) =>
            page.evaluate<A>(`new Promise((resolve, reject) => {
              const v = document.getElementById('wt-video');
              const timer = setTimeout(() => reject(new Error('${wait} did not come within 5 s; the video is at ' +
                v.currentTime + ' of ' + v.duration + ', ready ' + v.readyState + (v.error ? ', error ' + v.error.code : ''))), 5000);
              const done = () => { clearTimeout(timer); resolve(${then}) };
              ${wait === 'loadedmetadata' ? 'if (v.readyState > 0) return done();' : ''}
              v.addEventListener('${wait}', done, { once: true });
              ${wait === 'seeked' ? 'v.currentTime = Number(v.dataset.to);' : ''}
            })`);
          // The video's length once it loaded: the times below are all inside it.
          const loaded = async () => {
            const duration = await inPage<number>('loadedmetadata', 'v.duration');
            expect(duration).toBeGreaterThan(3.05);
          };
          // The state once the player drew time `t`: its own `seeked` handler runs before this one.
          const at = async (t: number) => {
            await page.evaluate(`document.getElementById('wt-video').dataset.to = '${t}'`);
            return inPage<State>('seeked', state);
          };
          await loaded();
          const seen = {
            before: await at(0.2),
            clicked: await at(1.1),
            gliding: await at(1.7),
            second: await at(2.05),
            typing: await at(2.5),
            after: await at(3.0),
          };
          // Turned off, it stays off after a reload; seeking shows nothing.
          await page.locator('#wt-cursor-on').uncheck({ timeout: 5_000 });
          const off = await page.evaluate<State>(state);
          await page.reload({ timeout: 10_000 });
          await loaded();
          const reloaded = await at(1.1);
          await page.locator('#wt-cursor-on').check({ timeout: 5_000 });
          // With less motion: no glide, no ripple; the cursor is at the next point at once.
          await page.emulateMedia({ reducedMotion: 'reduce' });
          const still = { clicked: await at(1.1), gliding: await at(1.7) };
          return { seen, off, reloaded, still };
        });
        const { seen } = result;
        const near = (got: [number, number] | null, want: [number, number]) => {
          expect(got).not.toBeNull();
          expect(got![0]).toBeCloseTo(want[0], 2);
          expect(got![1]).toBeCloseTo(want[1], 2);
        };
        expect(seen.before.letterboxed).toBe(true);
        expect(seen.before.toggle).toBe(true);
        expect(seen.before.cursor).toBeNull();
        expect(seen.before.label).toBeNull();
        // Just after the first click: the cursor at its point, a ripple there and its label.
        near(seen.clicked.cursor, [0.25, 0.5]);
        near(seen.clicked.ripple, [0.25, 0.5]);
        expect(seen.clicked.label).toBe('Click "One"');
        // Halfway through the glide to the second point (eased, so exactly halfway).
        near(seen.gliding.cursor, [0.5, 0.5]);
        expect(seen.gliding.ripple).toBeNull();
        // The label stays with what last happened, not the click the cursor is on its way to.
        expect(seen.gliding.label).toBe('Click "One"');
        near(seen.second.cursor, [0.75, 0.5]);
        near(seen.second.ripple, [0.75, 0.5]);
        expect(seen.second.label).toBe('Click "Two"');
        // Typing: a ring around the field, its label; the cursor rests where it last pressed.
        near(seen.typing.ring, [0.1, 0.1]);
        expect(seen.typing.label).toBe('Type "Ada"');
        near(seen.typing.cursor, [0.75, 0.5]);
        expect(seen.after.ring).toBeNull();
        near(seen.after.cursor, [0.75, 0.5]);
        // Off: nothing drawn, remembered across a reload.
        expect(result.off.on).toBe(false);
        expect(result.off.cursor).toBeNull();
        expect(result.off.label).toBeNull();
        expect(result.reloaded.on).toBe(false);
        expect(result.reloaded.cursor).toBeNull();
        expect(result.reloaded.ripple).toBeNull();
        // Less motion.
        near(result.still.clicked.cursor, [0.25, 0.5]);
        expect(result.still.clicked.ripple).toBeNull();
        near(result.still.gliding.cursor, [0.75, 0.5]);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    60_000,
  );
});
