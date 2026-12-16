import { LoginRequestSchema, MeSchema } from '../src';

test('rechaza un tipo de usuario que no pertenece a la sesión', () => {
  const result = MeSchema.safeParse({
    user: {
      id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
      name: 'Ana Demo',
      type: 'admin',
    },
  });
  expect(result.success).toBe(false);
});

test('rechaza un correo de login inválido', () => {
  const result = LoginRequestSchema.safeParse({
    email: 'correo-invalido',
    password: 'change-me-ana',
  });
  expect(result.success).toBe(false);
});
