import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll } from '@effect/vitest';
import { NodeServices } from '@effect/platform-node';
import { Config, Effect, Layer, Option } from 'effect';
import { BrowserPlaywright } from '../src/browser-playwright/index.js';
import { Browser } from '../src/core/index.js';

// What the real-browser tests share: the site they run against (served by plain `node:http`, a
// test fixture standing in for the user's site), and whether a browser is there at all. Each
// test file starts its own servers, so the files run in parallel.

export const pages: Record<string, string> = {
  '/': `<!doctype html><title>Fixture</title>
    <h1>Welcome to the fixture</h1>
    <form action="/dashboard">
      <label for="email">Email</label><input id="email" name="email">
      <button type="submit">Sign in</button>
    </form>`,
  '/dashboard': `<!doctype html><title>Dashboard</title><p>Signed in</p>`,
  // A chat whose earlier reply is still there; Enter posts what was typed a moment later.
  '/chat': `<!doctype html><title>Chat</title>
    <ul id="log"><li>My name is Markus</li></ul>
    <form onsubmit="event.preventDefault(); const t = this.m.value; this.m.value = '';
      setTimeout(() => { const li = document.createElement('li'); li.textContent = t;
      document.getElementById('log').append(li); }, 300)">
      <label for="m">Message</label><input id="m" name="m">
    </form>
    <a href="/chat">Start over</a>`,
  // A status line that Save replaces with a new one, and Retry rewrites in place.
  '/status': `<!doctype html><title>Status</title>
    <div id="s"><p>Saved</p></div>
    <button onclick="setTimeout(() => { const p = document.createElement('p'); p.textContent = 'Saved';
      document.getElementById('s').replaceChildren(p); }, 300)">Save</button>
    <button onclick="setTimeout(() => { document.querySelector('#s p').textContent = 'Saved'; }, 300)">Retry</button>`,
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
  // A sign-in form that remembers who signed in, for the live view's tests.
  '/sign-in': `<!doctype html><title>Sign in</title><link rel="icon" href="/pic.png">
    <form onsubmit="event.preventDefault(); document.cookie = 'who=ada; path=/; max-age=3600'; location = '/who'">
      <label for="e">Email</label><input id="e" name="e"><button type="submit">Sign in</button>
    </form>`,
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
  // Elements in the page that a person does not see, and one they do (`#control`): a button cut
  // off by its box's overflow; a fixed submenu trapped in a parent menu whose backdrop-filter holds
  // fixed elements and whose overflow clips it; a button under an opaque layer; one under a
  // transparent click catcher (seen); a faded one; a screen-reader-only note; a button in a frame
  // whose box in the page cuts it off; one below the fold (seen once scrolled to) and one that
  // never shows (display: none).
  '/onscreen': `<!doctype html><title>On screen</title>
    <style>body { margin: 0; font: 16px sans-serif } .box { width: 240px; margin: 8px }</style>
    <button id="control">Visible control</button>
    <div class="box" style="overflow: hidden; height: 40px"><div style="height: 60px"></div><button>Clipped button</button></div>
    <div class="box" role="menu" aria-label="Parent menu"
      style="position: relative; overflow: hidden; height: 60px; backdrop-filter: blur(8px)"><p style="margin: 0">Parent</p>
      <div role="menu" aria-label="Submenu" style="position: fixed; left: 400px; top: 10px; width: 160px; height: 40px; background: #eee"><button>Trapped item</button></div></div>
    <div class="box" style="position: relative; height: 40px"><button>Covered button</button><div class="cover" style="position: absolute; inset: 0; background: #fff"></div></div>
    <div class="box" style="position: relative; height: 40px"><button>Under a click catcher</button><div style="position: absolute; inset: 0"></div></div>
    <button style="opacity: 0">Faded button</button>
    <span class="sr" style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap">Screen reader note</span>
    <div class="box" style="overflow: hidden; height: 30px"><iframe class="framed" style="height: 120px; border: 0"
      srcdoc="<body style='margin: 0'><div style='height: 60px'></div><button>Framed below</button></body>"></iframe></div>
    <iframe class="faded" style="opacity: 0; height: 40px; border: 0" srcdoc="<button>In a faded frame</button>"></iframe>
    <div class="box" style="position: relative; height: 40px"><button>Beside a small cover</button><div class="corner"
      style="position: absolute; left: 0; top: 0; width: 6px; height: 6px; background: #000; z-index: 1"><div style="width: 240px; height: 40px"></div></div></div>
    <div style="display: none"><button>Never shown</button></div>
    <div style="height: 2000px"></div><button>Below the fold</button>`,
  // Ten clipped copies of a button, on a page whose IntersectionObserver never answers: every
  // look at one waits out its whole observe time.
  '/onscreen-slow': `<!doctype html><title>Slow to measure</title>
    <script>window.IntersectionObserver = class { observe() {} disconnect() {} }</script>
    ${Array.from({ length: 10 }, () => '<div style="overflow: hidden; height: 4px"><div style="height: 20px"></div><button>Clipped copy</button></div>').join('')}`,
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
export const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** How often `/flaky` was asked for: it answers 500 from the second time on. */
let flakyHits = 0;

/** Where the cross-site frame of `/editor` comes from: a second server, as `localhost`. */
let remoteOrigin = '';
export const remoteOriginOf = () => remoteOrigin;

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

/** How many `/held` requests the client closed. */
export const heldClosed = { count: 0 };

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
      if (path === '/held') {
        // Headers, then a body that never ends, until the client closes it.
        response.writeHead(200, { 'content-type': 'text/html' });
        response.write('<p>');
        request.on('close', () => heldClosed.count++);
        return;
      }
      if (path === '/big.png') {
        response.writeHead(200, { 'content-type': 'image/png' });
        return response.end(Buffer.alloc(200 * 1024));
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

/** The base URL of this test file's fixture site, once `useFixtureSite` started it. */
let base = '';
export const fixtureUrl = () => base;

/**
 * Starts the fixture site (and the second server its cross-site frames come from) before the
 * tests of the enclosing `describe`, and closes both after them.
 */
export const useFixtureSite = () => {
  let server: Server;
  let remote: Server;
  beforeAll(async () => {
    closedPort = await freePort();
    server = await serve();
    remote = await serve();
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    remoteOrigin = `http://localhost:${(remote.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => remote.close(() => resolve()));
  });
};

// A display to open a headed browser on; without one, the test that needs it is skipped.
export const display = await Effect.runPromise(
  Effect.gen(function* () {
    return Option.getOrUndefined(yield* Config.option(Config.NonEmptyString('DISPLAY')));
  }),
);

// Skipped, not failed, on machines without a browser: doctor is the place that reports that.
export const found = await Effect.runPromise(
  Effect.gen(function* () {
    return yield* (yield* Browser).detect;
  }).pipe(
    Effect.provide(BrowserPlaywright.pipe(Layer.provide(NodeServices.layer))),
    Effect.orElseSucceed(() => undefined),
  ),
);
if (!found) {
  console.warn(
    'Skipping the real-browser test: no Chrome, Edge or Playwright Chromium could be launched.',
  );
}
