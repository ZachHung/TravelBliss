import { createCipheriv, randomBytes } from 'crypto';
import { type CookieOptions } from 'express';
import { httpRefreshCookie } from './refresh-cookie';

// A request carrying these cookies, and a response recording what is set or cleared on it
const http = (cookies: Record<string, string> = {}) => {
  const set: Record<string, { value: string; options: CookieOptions }> = {};
  const cleared: Record<string, CookieOptions> = {};
  const res = {
    cookie: (name: string, value: string, options: CookieOptions) =>
      (set[name] = { value, options }),
    clearCookie: (name: string, options: CookieOptions) => (cleared[name] = options),
  };
  const cookie = httpRefreshCookie({ req: { cookies }, res } as never);
  return { cookie, set, cleared };
};

// The token's expiry, in Unix seconds, as the session rules hand it over
const exp = Math.floor(new Date('2026-12-01T00:00:00Z').getTime() / 1000);

describe('httpRefreshCookie', () => {
  it('writes the token encrypted, expiring exactly at its exp, and reads it back', () => {
    const { cookie, set } = http();

    cookie.write('the.refresh.token', exp);

    expect(set.tb_rf.value).toMatch(/^gcm:/);
    expect(set.tb_rf.value).not.toContain('the.refresh.token');
    expect(set.tb_rf.options).toMatchObject({
      expires: new Date(exp * 1000),
      httpOnly: true,
      sameSite: 'lax',
    });
    expect(http({ tb_rf: set.tb_rf.value }).cookie.read()).toBe('the.refresh.token');
  });

  it('reads no token from a missing or tampered cookie', () => {
    const { cookie, set } = http();
    cookie.write('the.refresh.token', exp);
    const sent = set.tb_rf.value;
    const flipped = `${sent.slice(0, -1)}${sent.endsWith('0') ? '1' : '0'}`;

    expect(http().cookie.read()).toBeUndefined();
    expect(http({ tb_rf: flipped }).cookie.read()).toBeUndefined();
  });

  it('still reads a CBC cookie from before the switch to GCM', () => {
    const iv = randomBytes(16);
    const cipher = createCipheriv(
      // eslint-disable-next-line sonarjs/encryption-secure-mode -- builds a pre-GCM cookie on purpose
      'aes-256-cbc',
      Buffer.from(process.env.API_ENCRYPTION_KEY!),
      iv
    );
    const legacy = `${iv.toString('hex')}:${Buffer.concat([cipher.update('old.token'), cipher.final()]).toString('hex')}`;

    expect(http({ tb_rf: legacy }).cookie.read()).toBe('old.token');
  });

  it('clears it with the attributes it was set with, so the browser replaces that cookie', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const { cookie, cleared } = http();

    cookie.clear();
    vi.unstubAllEnvs();

    expect(cleared.tb_rf).toMatchObject({ sameSite: 'lax', secure: true, httpOnly: true });
  });
});
