import { afterEach, describe, expect, it } from 'vitest';
import { setTheme } from './theme';

afterEach(() => {
  document.head.innerHTML = '';
  setTheme('system');
});

describe('theme', () => {
  it('the browser bar colour follows the in-app Light or Dark choice, and System gives it back', () => {
    document.head.innerHTML =
      '<meta name="theme-color" content="#f7f8f4" media="(prefers-color-scheme: light)">' +
      '<meta name="theme-color" content="#132e29" media="(prefers-color-scheme: dark)">';
    const colours = () => [...document.querySelectorAll('meta[name=theme-color]')].map((m) => m.getAttribute('content'));
    setTheme('dark');
    expect(colours()).toEqual(['#132e29', '#132e29']);
    setTheme('light');
    expect(colours()).toEqual(['#f7f8f4', '#f7f8f4']);
    setTheme('system');
    expect(colours()).toEqual(['#f7f8f4', '#132e29']);
  });
});
