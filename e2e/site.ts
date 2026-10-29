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
 * Everything else works: /, /pricing and the /contact form.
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
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      const html = pages[path];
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
