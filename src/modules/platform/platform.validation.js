import { z } from 'zod';

const subscription = z.object({
  plan: z.string().max(30).default('starter'),
  status: z.enum(['trial', 'active', 'expired', 'cancelled']).default('trial'),
  startsOn: z.string().max(10).optional(),
  expiresOn: z.string().max(10).optional(),
});

export const createSchoolBody = z.object({
  name: z.string().trim().max(100).min(2),
  code: z.string().regex(/^[a-z0-9-]{2,20}$/i, 'Code: 2-20 letters, numbers or dashes'),
  address: z.string().max(300).optional(), phone: z.string().max(20).optional(), board: z.string().max(60).optional(),
  email: z.string().max(254).email().optional().or(z.literal('')),
  subscription: subscription.optional(),
  admin: z.object({ name: z.string().trim().max(100).min(2), email: z.string().max(254).email(), phone: z.string().trim().max(20), dob: z.string().max(10), password: z.string().max(128).optional() }).optional(),
});

export const updateSchoolBody = z.object({
  name: z.string().trim().max(100).min(2), address: z.string().max(300), phone: z.string().max(20), board: z.string().max(60), email: z.string().max(254),
  status: z.enum(['active', 'suspended', 'archived']),
}).partial();

export const updateSubscriptionBody = subscription.partial().extend({
  plan: z.string().max(30).optional(), status: z.enum(['trial', 'active', 'expired', 'cancelled']).optional(),
});

export const createAdminBody = z.object({
  name: z.string().trim().max(100).min(2), email: z.string().max(254).email(), phone: z.string().trim().max(20), dob: z.string().max(10), loginId: z.string().max(100).optional(), password: z.string().max(128).optional(),
});

export const userStatusBody = z.object({ status: z.enum(['active', 'disabled']) });
