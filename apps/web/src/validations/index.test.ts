import { z } from 'zod';
import createValidationSchema, { newPassword } from './index';

describe('createValidationSchema', () => {
  const schema = createValidationSchema<{ name: string; age: number }>({
    name: z.string().min(1, 'required'),
    age: z.number().min(18, 'too young'),
  });

  it('accepts valid values', () => {
    expect(schema.safeParse({ name: 'An', age: 20 }).success).toBe(true);
  });

  it('reports the message of each failing field', () => {
    const result = schema.safeParse({ name: '', age: 10 });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.message)).toEqual(['required', 'too young']);
  });
});

describe('newPassword', () => {
  // Built at runtime: secret scanners flag password-like literals, even in tests
  const messages = (password: string) =>
    newPassword.safeParse(password).error?.issues.map(({ message }) => message) ?? [];

  it('is 8 characters to 72 bytes, as the API checks, counted in bytes', () => {
    expect(messages('a'.repeat(7))).toEqual(['Password should have at least 8 characters']);
    expect(messages('a'.repeat(72))).toEqual([]);
    // Spaces at either end don't count towards the 8, so spaces alone never pass
    expect(messages(' '.repeat(8))).toEqual(['Password should have at least 8 characters']);
    expect(messages(` ${'a'.repeat(7)} `)).toEqual(['Password should have at least 8 characters']);
    expect(messages(`my pass word`)).toEqual([]);
    // 24 and 25 characters, each '€' 3 bytes: 72 and 75 bytes
    expect(messages('€'.repeat(24))).toEqual([]);
    expect(messages('€'.repeat(25))).toEqual([
      'Password is too long: at most 72 bytes, so fewer characters in some scripts',
    ]);
  });
});
