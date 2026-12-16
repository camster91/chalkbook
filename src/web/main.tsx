import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { recoverFromChunkError } from './reload';
import { appRoutes } from './routes';
import { applyStoredTheme } from './theme';
import './styles/tokens.css';
import './styles/sprig.css';
import './styles/polish.css';

applyStoredTheme();

// Vite fires this when a code file it is loading cannot be fetched (an old tab after a deploy).
// Reload once; if that already happened in the last minute, let the error reach RootError.
window.addEventListener('vite:preloadError', (event) => {
  if (recoverFromChunkError()) event.preventDefault();
});

// A data router, so forms can hold back navigation while they have unsaved changes (unsaved.tsx).
const router = createBrowserRouter(appRoutes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
