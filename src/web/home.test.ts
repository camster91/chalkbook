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

  it('sends every Start free and Sign in link to /signin', () => {
    const links = [...html.matchAll(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
    const cta = links.filter(([, , text]) => /^(Start free|Sign in)$/.test(text.replace(/<[^>]*>/g, '').trim()));
    expect(cta.length).toBeGreaterThanOrEqual(5);
    for (const [, href] of cta) expect(href).toBe('/signin');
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
