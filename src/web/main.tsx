import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { App } from './App';
import { applyStoredTheme } from './theme';
import './styles/tokens.css';
import './styles/sprig.css';

applyStoredTheme();

// A data router, so forms can hold back navigation while they have unsaved changes (unsaved.tsx).
// App keeps its own <Routes>.
const router = createBrowserRouter([{ path: '*', element: <App /> }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
