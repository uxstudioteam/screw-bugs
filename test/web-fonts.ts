import type { Page } from 'playwright-core';

// Google Fonts, where the report and the walkthrough load Geist and Geist Mono from, as the
// tests see it: the exact links the pages' heads carry, and a way to keep a real browser off
// those hosts so no test depends on the network.

/** Google Fonts' links in a page's head: Geist 400, 500, 600 and 700, and Geist Mono 400 and 500. */
export const GOOGLE_FONTS_LINKS = [
  '<link rel="preconnect" href="https://fonts.googleapis.com" />',
  '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />',
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&amp;family=Geist+Mono:wght@400;500&amp;display=swap" />',
] as const;

/** `page` without Google Fonts' links, to check that it loads nothing else from outside. */
export const withoutGoogleFontsLinks = (page: string) =>
  GOOGLE_FONTS_LINKS.reduce((out, link) => out.replace(link, ''), page);

/**
 * Answers Google Fonts' stylesheet in `page` with an empty one and refuses its fonts, so a report
 * or walkthrough opened there never reaches the network and shows its system fonts. Boundary:
 * Playwright's API is promises.
 */
export const withoutGoogleFonts = (page: Page) =>
  page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.request().url().startsWith('https://fonts.googleapis.com/')
      ? route.fulfill({ status: 200, contentType: 'text/css', body: '' })
      : route.abort(),
  );
