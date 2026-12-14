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

function apply(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === 'system') delete root.dataset.theme;
  else root.dataset.theme = choice;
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
