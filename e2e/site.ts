import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Effect } from 'effect';

/*
 * A tiny fixture website with two planted, deterministic bugs:
 *
 * - /signup rejects every real email address ("Please enter a valid email address"), because its
 *   check does not allow a dot after the @.
 * - The header links to /blog, which returns 404.
 *
 * Everything else works: /, /pricing, the /contact form and /portfolio, an "AI portfolio
 * generator" that takes a PDF résumé (and turns away a file that is not one) and shows a
 * portfolio about 8 seconds later, also when the page is reloaded while it generates. The
 * portfolio is shown in a preview `<iframe>`, as real generators do: switching its template
 * restyles it after a moment (the iframe is marked `preview--restyling` meanwhile), and its
 * contact section is below the preview's first screen.
 */

const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${title} | Acme Notes</title></head>
<body>
<header>
  <nav>
    <a href="/">Home</a> <a href="/pricing">Pricing</a> <a href="/blog">Blog</a>
    <a href="/contact">Contact</a> <a href="/signup">Sign up</a>
  </nav>
</header>
<main>
${body}
</main>
</body>
</html>`;

/** A form that answers in place, so a case can expect the message without a page load. */
const form = (fields: string, button: string, script: string) => `
<form id="form" novalidate>
${fields}
  <button type="submit">${button}</button>
</form>
<p id="message" role="status"></p>
<script>
  const form = document.getElementById('form');
  const message = document.getElementById('message');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = (name) => form.elements[name].value.trim();
    ${script}
  });
</script>`;

const pages: Record<string, string> = {
  '/': page(
    'Home',
    `<h1>Welcome to Acme Notes</h1>
<p>Take notes that stay out of your way. Free for personal use.</p>
<p><a href="/signup">Create your free account</a></p>`,
  ),
  '/pricing': page(
    'Pricing',
    `<h1>Pricing</h1>
<ul>
  <li>Free: unlimited notes on one device</li>
  <li>Pro: $8 per month, sync across all your devices</li>
</ul>`,
  ),
  '/contact': page(
    'Contact',
    `<h1>Contact us</h1>
${form(
  `  <p><label for="email">Your email</label> <input id="email" name="email" type="email"></p>
  <p><label for="body">Message</label> <textarea id="body" name="body"></textarea></p>`,
  'Send message',
  `if (!value('email') || !value('body')) {
      message.textContent = 'Please fill in your email and a message.';
    } else {
      message.textContent = "Thanks! We'll get back to you within a day.";
    }`,
)}`,
  ),
  '/signup': page(
    'Sign up',
    `<h1>Create your account</h1>
${form(
  `  <p><label for="name">Name</label> <input id="name" name="name"></p>
  <p><label for="email">Email</label> <input id="email" name="email" type="email"></p>
  <p><label for="password">Password</label> <input id="password" name="password" type="password"></p>`,
  'Create account',
  `// The planted bug: no dot allowed after the @, so every real address is "invalid".
    if (!/^[^@\\s]+@[^@\\s.]+$/.test(value('email'))) {
      message.textContent = 'Please enter a valid email address.';
    } else if (value('password').length < 8) {
      message.textContent = 'Your password needs at least 8 characters.';
    } else {
      message.textContent = 'Welcome aboard, ' + value('name') + '!';
    }`,
)}`,
  ),
};

/** How long the portfolio generator "works" after a PDF is uploaded. */
export const GENERATION_MS = 8_000;

/** How long switching the preview's template takes. */
export const RESTYLE_MS = 2_000;

/*
 * The upload is a styled button in front of a hidden file input, as real dropzones are. Only a
 * real PDF (it starts with %PDF-) is taken. The generation lives in sessionStorage, so a reload
 * while it runs picks it up where it was. Once ready, the portfolio shows in a preview iframe.
 */
pages['/portfolio'] = page(
  'Portfolio generator',
  `<h1>Turn your résumé into a portfolio</h1>
<input id="file" type="file" accept="application/pdf,.pdf" style="display:none">
<button id="pick" type="button">Upload résumé</button>
<p id="status" role="status"></p>
<div id="result" hidden>
  <p>Template: <button type="button" data-template="classic">Classic</button>
    <button type="button" data-template="bold">Bold</button></p>
  <iframe class="preview" title="Portfolio preview" src="about:blank"
    style="width: 720px; height: 360px; border: 1px solid #999"></iframe>
</div>
<script>
  const preview = document.querySelector('iframe.preview');
  const showPreview = (template) => {
    preview.src = '/portfolio/preview?template=' + template;
    document.getElementById('result').hidden = false;
  };
  for (const button of document.querySelectorAll('[data-template]'))
    button.addEventListener('click', () => {
      preview.classList.add('preview--restyling');
      setTimeout(() => {
        preview.addEventListener('load', () => preview.classList.remove('preview--restyling'), {
          once: true,
        });
        showPreview(button.dataset.template);
      }, ${RESTYLE_MS});
    });
  const status = document.getElementById('status');
  const file = document.getElementById('file');
  document.getElementById('pick').addEventListener('click', () => file.click());
  const show = () => {
    const job = JSON.parse(sessionStorage.getItem('portfolio') || 'null');
    if (!job) return;
    const left = job.startedAt + ${GENERATION_MS} - Date.now();
    if (left > 0) {
      status.textContent = 'Generating your portfolio from ' + job.name + '…';
      setTimeout(show, left);
    } else {
      status.textContent = 'Your portfolio is ready: 3 projects found in ' + job.name + '.';
      if (preview.src.endsWith('about:blank')) showPreview('classic');
    }
  };
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    if (!chosen) return;
    const head = new TextDecoder().decode(await chosen.slice(0, 5).arrayBuffer());
    if (head !== '%PDF-') {
      status.textContent = 'That is not a PDF. Please upload your résumé as a PDF.';
      return;
    }
    sessionStorage.setItem('portfolio', JSON.stringify({ name: chosen.name, startedAt: Date.now() }));
    show();
  });
  show();
</script>`,
);

/** The generated portfolio, as the preview iframe shows it; tall, so its end needs scrolling. */
const portfolioPreview = (template: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Nadia Novak</title>
<style>body { font: 16px sans-serif; margin: 24px; ${
  template === 'bold' ? 'background: #111; color: #fff; font-weight: 700' : 'background: #fff'
} } .project { height: 420px }</style></head>
<body>
<h1>Hi, I'm Nadia Novak</h1>
<p>Product designer. Template: ${template === 'bold' ? 'Bold' : 'Classic'}</p>
<section class="project"><h2>Project 1: Field notes app</h2></section>
<section class="project"><h2>Project 2: Clinic booking</h2></section>
<section class="project"><h2>Project 3: Bike share</h2></section>
<section id="contact"><h2>Get in touch</h2><p>nadia.novak@example.com</p></section>
</body></html>`;

const notFound = page('Not found', '<h1>404</h1><p>This page does not exist.</p>');

export interface FixtureSite {
  readonly url: string;
}

/**
 * Serves the fixture site on 127.0.0.1 on a random free port, until the scope closes. The server
 * is plain `node:http`: its request handler is synchronous and needs nothing from Effect.
 */
export const startSite = Effect.acquireRelease(
  Effect.callback<Server>((resume) => {
    const server = createServer((request, response) => {
      const asked = new URL(request.url ?? '/', 'http://localhost');
      const path = asked.pathname;
      const html =
        path === '/portfolio/preview'
          ? portfolioPreview(asked.searchParams.get('template') ?? 'classic')
          : pages[path];
      response.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html ?? notFound);
    });
    server.listen(0, '127.0.0.1', () => resume(Effect.succeed(server)));
  }),
  (server) =>
    Effect.callback<void>((resume) => {
      server.closeAllConnections();
      server.close(() => resume(Effect.void));
    }),
).pipe(
  Effect.map((server): FixtureSite => {
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}` };
  }),
);
