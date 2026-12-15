import { Hono } from 'hono';
import type { Env } from '../env';
import { getSetting } from '../settings';

// Public, no sign-in: the two contact addresses the sign-in, Settings and Privacy pages show.
// Only these two settings ever leave through here.
export const publicInfoRoutes = new Hono<{ Bindings: Env }>();

publicInfoRoutes.get('/', async (c) =>
  c.json({
    supportEmail: (await getSetting(c.env.DB, 'support_email')) || null,
    privacyContactEmail: (await getSetting(c.env.DB, 'privacy_contact_email')) || null,
  }),
);
