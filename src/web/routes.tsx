import type { RouteObject } from 'react-router';
import { App } from './App';
import { RootError } from './RootError';

// One route holds the whole app (App keeps its own <Routes>); its errorElement catches any render
// error, including a lazy screen whose code file is gone after a deploy.
export const appRoutes: RouteObject[] = [{ path: '*', element: <App />, errorElement: <RootError /> }];
