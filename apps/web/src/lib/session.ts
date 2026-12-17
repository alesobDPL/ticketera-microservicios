import { ApiErrorSchema, ERROR_CODES, LoginRequestSchema, MeSchema, type Me } from '@ticketera/contracts';

const sessionRequest = { credentials: 'same-origin', cache: 'no-store' } as const;

async function readUser(response: Response): Promise<Me['user']> {
  if (!response.ok) throw ApiErrorSchema.parse(await response.json());
  return MeSchema.parse(await response.json()).user;
}

export async function fetchMe(signal?: AbortSignal): Promise<Me['user'] | null> {
  const response = await fetch('/api/me', { ...sessionRequest, signal });
  if (response.status === 401) return null;
  return readUser(response);
}

export async function enterAsGuest(): Promise<Me['user']> {
  const response = await fetch('/api/auth/guest', { ...sessionRequest, method: 'POST' });
  return readUser(response);
}

export async function login(email: string, password: string): Promise<Me['user']> {
  const credentials = LoginRequestSchema.safeParse({ email, password });
  if (!credentials.success) {
    throw ApiErrorSchema.parse({
      error: { code: 'invalid_credentials', message: ERROR_CODES.invalid_credentials.message },
    });
  }

  const response = await fetch('/api/auth/login', {
    ...sessionRequest,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials.data),
  });
  return readUser(response);
}

export async function logout(): Promise<void> {
  const response = await fetch('/api/auth/logout', { ...sessionRequest, method: 'POST' });
  if (!response.ok) throw ApiErrorSchema.parse(await response.json());
}
