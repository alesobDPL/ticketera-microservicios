import { z } from 'zod';

export const SESSION_COOKIE = 'ticketera_session';
export const INTERNAL_USER_HEADER = 'x-user-id';
export const INTERNAL_USER_EMAIL_HEADER = 'x-user-email';

export const UserTypeSchema = z.enum(['fixed', 'guest']);

export const MeSchema = z.object({
  user: z.object({
    id: z.uuid(),
    name: z.string(),
    type: UserTypeSchema,
  }),
});

export const LoginRequestSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(200),
});

export type UserType = z.infer<typeof UserTypeSchema>;
export type Me = z.infer<typeof MeSchema>;
export type LoginRequest = z.infer<typeof LoginRequestSchema>;
