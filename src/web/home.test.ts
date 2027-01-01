// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync(new URL('./home.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('./styles/home.css', import.meta.url), 'utf8');

describe('static home page', () => {
  it('has the headline and no script', () => {
    expect(html).toContain('<h1>Free bookkeeping for Canadian trades and studios.</h1>');
    expect(html).not.toContain('<script');
  });

  it('says AI entries are marked for checking, not that they wait', () => {
    expect(html).toContain('Anything the AI adds is marked for you to check before you file.');
    expect(html).not.toContain('Nothing counts until you confirm');
    expect(html).toContain('<strong>AI entries to check</strong>');
    expect(html).toContain('<li>Charge PST or QST</li>');
  });

  it('promises only what the app does: one company per sign-in, and no Quebec businesses yet', () => {
    expect(html).not.toMatch(/more than one company/i);
    expect(html).toContain('<li>Work for businesses based in Quebec</li>');
  });

  it('has a skip link to the main content', () => {
    expect(html).toMatch(/<body>\s*<a class="h-skip" href="#main">Skip to content<\/a>/);
    expect(html).toContain('<main id="main">');
    expect(css).toMatch(/\.h-skip:focus\{top:/);
  });

  it('sends Sign in to /signin, and Start free to the same page worded for new people', () => {
    const links = [...html.matchAll(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
    const cta = links.filter(([, , text]) => /^(Start free|Sign in)$/.test(text.replace(/<[^>]*>/g, '').trim()));
    expect(cta.length).toBeGreaterThanOrEqual(5);
    for (const [, href, text] of cta) expect(href).toBe(text.includes('Start free') ? '/signin?new=1' : '/signin');
  });

  it('has the head metadata', () => {
    expect(html).toContain('<meta name="description"');
    expect(html).toContain('<link rel="canonical" href="https://chalkbook.ca/">');
    expect(html).toContain('property="og:title"');
    expect(html).toMatch(/property="og:image" content="https:\/\/chalkbook\.ca\/home\/og\.png"/);
  });

  it('gives every image alt, width and height', () => {
    const imgs = html.match(/<img\b[^>]*>/g) ?? [];
    expect(imgs.length).toBe(3);
    for (const img of imgs) {
      expect(img).toMatch(/\salt="[^"]+"/);
      expect(img).toMatch(/\swidth="\d+"/);
      expect(img).toMatch(/\sheight="\d+"/);
    }
  });

  it('loads nothing from the network and stays small', () => {
    expect(html + css).not.toMatch(/fonts\.googleapis|https?:\/\/(?!chalkbook\.ca)/);
    expect(Buffer.byteLength(html) + Buffer.byteLength(css)).toBeLessThan(60 * 1024);
  });
});
