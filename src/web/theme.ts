// Light and dark themes. With no stored choice the page follows prefers-color-scheme (tokens.css
// handles that when <html> has no data-theme). The Settings toggle calls setTheme.
export type ThemeChoice = 'light' | 'dark' | 'system';
const KEY = 'sprig-theme';

export function storedTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

// The browser bar colour: index.html has one <meta name="theme-color"> per colour scheme. A
// chosen theme sets both to its colour; System puts each back.
function applyBarColour(choice: ThemeChoice): void {
  const metas = [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  for (const m of metas) if (!m.dataset.own) m.dataset.own = m.content;
  const own = (scheme: string) => metas.find((m) => (m.getAttribute('media') ?? '').includes(scheme))?.dataset.own;
  for (const m of metas) m.content = (choice === 'system' ? m.dataset.own : own(choice)) ?? m.dataset.own ?? m.content;
}

function apply(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') delete root.dataset.theme;
  else root.dataset.theme = choice;
  applyBarColour(choice);
}

export function setTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Storage can be blocked; the choice still applies for this visit.
  }
  apply(choice);
}

/** Called once at start-up, before the first render. */
export function applyStoredTheme(): void {
  apply(storedTheme());
}
