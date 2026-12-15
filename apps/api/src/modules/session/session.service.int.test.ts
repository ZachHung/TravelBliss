import dayjs from 'dayjs';
import { useBackingServices } from '@integration/backing-services';
import { ErrorCode } from '@/core/shared/error-code';
import { RateLimiter } from '@/modules/rate-limit/rate-limiter';
import { memoryCookie } from './session.fakes';
import { SessionService } from './session.service';

const backing = useBackingServices();

// Real Redis: refresh tokens, the blacklist, valid-from, and their expiry. Users are not this module's storage
const setup = () => {
  const store = backing.redis;
  const users = { findById: vi.fn().mockResolvedValue({ id: 'u1' }) };
  const service = new SessionService(users as never, store, new RateLimiter(store));
  return { store, users, service };
};

describe('SessionService against Redis', () => {
  it('rotates the refresh token, and rejects and revokes it when used twice', async () => {
    const { service, store } = setup();
    const started = memoryCookie();
    await service.start('u1', { remember: true }, started);

    const first = memoryCookie(started.token);
    expect((await service.refresh(first, '203.0.113.7')).accessToken).toBeTruthy();
    expect(first.token).not.toBe(started.token);

    // The old token is now a used one...
    await expect(service.refresh(memoryCookie(started.token), '203.0.113.7')).rejects.toMatchObject(
      {
        extensions: { code: ErrorCode.INVALID_TOKEN },
      }
    );
    // ...and reusing it revoked the new token as well
    expect(await store.keys('refreshToken:*')).toEqual([]);
  });

  it('refuses to refresh without a cookie, or for a user that no longer exists', async () => {
    const { service, users } = setup();
    await expect(service.refresh(memoryCookie(), '203.0.113.7')).rejects.toMatchObject({
      extensions: { code: ErrorCode.INVALID_COOKIES },
    });

    const started = memoryCookie();
    await service.start('u1', { remember: true }, started);
    users.findById.mockRejectedValue(new Error('gone'));
    await expect(service.refresh(memoryCookie(started.token), '203.0.113.7')).rejects.toThrow(
      'gone'
    );
  });

  it('authenticate accepts a valid access token, and rejects it after end()', async () => {
    const { service } = setup();
    const { accessToken } = await service.start('u1', { remember: false }, memoryCookie());
    const header = `Bearer ${accessToken}`;

    const auth = await service.authenticate(header);
    expect(auth).toMatchObject({ user: { id: 'u1' }, token: accessToken });

    await service.end(auth!, memoryCookie());

    expect(await service.authenticate(header)).toBeUndefined();
  });

  it('authenticate rejects a token whose blacklist key is set', async () => {
    const { service, store } = setup();
    const { accessToken } = await service.start('u1', { remember: false }, memoryCookie());
    await store.set(`blacklist:${accessToken}`, accessToken);

    expect(await service.authenticate(`Bearer ${accessToken}`)).toBeUndefined();
  });

  it('end blocks the access token even without a refresh cookie, and deletes the refresh token it was sent', async () => {
    const { service, store } = setup();
    const remembered = memoryCookie();
    await service.start('u1', { remember: true }, remembered);
    const auth = {
      user: { id: 'u1' },
      token: 'access-token',
      exp: dayjs().add(1, 'hour').unix(),
    } as never;

    expect(await service.end(auth, memoryCookie())).toBe(true);
    expect(await store.exists('blacklist:access-token')).toBe(1);

    expect(await service.end(auth, remembered)).toBe(true);
    expect(await store.keys('refreshToken:*')).toEqual([]);
    expect(remembered.cleared).toBe(true);
  });

  describe('endOtherSessions', () => {
    // Token times have one-second resolution, so the clock moves between "before" and "after". Only Date is faked
    // (ioredis needs real timers), from now: Redis expires keys by its own clock
    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }));
    afterEach(() => vi.useRealTimers());

    const signIn = async (service: SessionService) => {
      const cookie = memoryCookie();
      const { accessToken } = await service.start('u1', { remember: true }, cookie);
      return { accessToken, cookie };
    };

    it('revokes every other device, access and refresh tokens alike, and keeps this one signed in', async () => {
      const { service } = setup();
      const phone = await signIn(service);
      const laptop = await signIn(service);
      vi.setSystemTime(Date.now() + 2000);

      const fresh = await service.endOtherSessions('u1', laptop.cookie);

      // The phone: its unexpired access token stops working, and so does its refresh token
      expect(await service.authenticate(`Bearer ${phone.accessToken}`)).toBeUndefined();
      await expect(
        service.refresh(memoryCookie(phone.cookie.token), '203.0.113.7')
      ).rejects.toMatchObject({
        extensions: { code: ErrorCode.INVALID_TOKEN },
      });
      // The laptop's old token too; the fresh pair works, and its refresh cookie was re-issued
      expect(await service.authenticate(`Bearer ${laptop.accessToken}`)).toBeUndefined();
      expect(await service.authenticate(`Bearer ${fresh.accessToken}`)).toMatchObject({
        user: { id: 'u1' },
      });
      await expect(
        service.refresh(memoryCookie(laptop.cookie.token), '203.0.113.7')
      ).resolves.toMatchObject({
        accessToken: expect.any(String),
      });
    });

    it('re-issues no refresh cookie when this device was not remembered', async () => {
      const { service } = setup();
      await service.start('u1', { remember: false }, memoryCookie());
      vi.setSystemTime(Date.now() + 2000);

      const cookie = memoryCookie();
      await service.endOtherSessions('u1', cookie);

      expect(cookie.token).toBeUndefined();
    });
  });

  describe('session lifetime (idle 7d, absolute cap 20d in tests)', () => {
    const day = 24 * 60 * 60 * 1000;
    // From now, a whole second (token times are seconds): every expiry lies ahead of Redis' real clock
    let start: Date;
    beforeEach(() => {
      start = new Date(Math.floor(Date.now() / 1000) * 1000);
      vi.useFakeTimers({ toFake: ['Date'], now: start });
    });
    afterEach(() => vi.useRealTimers());

    // When the browser will drop the cookie: the expiry the rules handed the cookie
    const cookieExpiry = (cookie: ReturnType<typeof memoryCookie>) => cookie.exp! * 1000;
    const refreshKeyExpiry = async (store: ReturnType<typeof setup>['store']) => {
      const [key] = await store.keys('refreshToken:*');
      return (await store.expiretime(key)) * 1000;
    };

    // (idle timeout) nothing for longer than 7 days: the refresh token has expired
    it('ends an idle session after 7 days without a refresh', async () => {
      const { service } = setup();
      const cookie = memoryCookie();
      await service.start('u1', { remember: true }, cookie);

      vi.setSystemTime(start.getTime() + 8 * day);
      await expect(service.refresh(cookie, '203.0.113.7')).rejects.toMatchObject({
        extensions: { code: ErrorCode.INVALID_TOKEN },
      });
    });

    it('expires the cookie, the refresh token and its Redis key together', async () => {
      const { service, store } = setup();
      const cookie = memoryCookie();
      await service.start('u1', { remember: true }, cookie);

      expect(cookieExpiry(cookie)).toBe(start.getTime() + 7 * day);
      expect(await refreshKeyExpiry(store)).toBe(cookieExpiry(cookie));
    });

    it('slides with activity but never past 20 days from the original sign-in', async () => {
      const { service } = setup();
      const cookie = memoryCookie();
      await service.start('u1', { remember: true }, cookie);

      vi.setSystemTime(start.getTime() + 5 * day);
      await service.refresh(cookie, '203.0.113.7');
      expect(cookieExpiry(cookie)).toBe(start.getTime() + 12 * day);

      vi.setSystemTime(start.getTime() + 10 * day);
      await service.refresh(cookie, '203.0.113.7');
      expect(cookieExpiry(cookie)).toBe(start.getTime() + 17 * day);

      vi.setSystemTime(start.getTime() + 16 * day);
      await service.refresh(cookie, '203.0.113.7');
      // Idle would give day 23; the cap from the day-0 sign-in wins
      expect(cookieExpiry(cookie)).toBe(start.getTime() + 20 * day);

      vi.setSystemTime(start.getTime() + 21 * day);
      await expect(service.refresh(cookie, '203.0.113.7')).rejects.toMatchObject({
        extensions: { code: ErrorCode.INVALID_TOKEN },
      });
    });
  });
});
