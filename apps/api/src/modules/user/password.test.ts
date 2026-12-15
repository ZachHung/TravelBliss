import type * as Bcrypt from 'bcrypt';
import { hash } from 'bcrypt';
import { hashPassword, noPasswordHash, passwordMatches } from './password';

// The real bcrypt, with hash watched and able to fail
vi.mock('bcrypt', async (importOriginal) => {
  const bcrypt = await importOriginal<typeof Bcrypt>();
  return { ...bcrypt, hash: vi.fn(bcrypt.hash) };
});

// Built at runtime: secret scanners flag password-like literals, even in tests
const secret = 's'.repeat(9);

describe('passwordMatches', () => {
  it("checks a real user's password without building the no-password hash", async () => {
    const user = { password: await hashPassword(secret) };
    vi.mocked(hash).mockClear();

    expect(await passwordMatches(user, secret)).toBe(true);
    expect(hash).not.toHaveBeenCalled();
  });

  it('builds the no-password hash again after a failed build, instead of failing every sign-in after it', async () => {
    vi.mocked(hash).mockRejectedValueOnce(new Error('cannot hash'));
    await expect(passwordMatches(null, secret)).rejects.toThrow('cannot hash');

    expect(await passwordMatches(null, secret)).toBe(false);
  });

  it('builds the no-password hash once: once built (the API does at startup), a sign-in only compares', async () => {
    await noPasswordHash();
    vi.mocked(hash).mockClear();

    expect(await passwordMatches(null, secret)).toBe(false);
    expect(await passwordMatches({ password: null }, secret)).toBe(false);
    expect(hash).not.toHaveBeenCalled();
  });
});
