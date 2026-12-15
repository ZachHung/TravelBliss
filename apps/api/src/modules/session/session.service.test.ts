import { sign } from 'jsonwebtoken';
import { ErrorCode } from '@/core/shared/error-code';
import { LIMITS } from '@/modules/rate-limit/rate-limiter';
import { UserNotFoundException } from '@/modules/user/user.exception';
import { memoryCookie } from './session.fakes';
import { SessionService } from './session.service';

// The rules that don't depend on what Redis does: a stub that stores nothing and finds nothing is enough. What
// Redis keeps (rotation, revocation, expiry) is session.service.int.test.ts, and the cookie itself refresh-cookie.test.ts
const setup = () => {
  const store = {
    get: vi.fn().mockResolvedValue(null),
    mget: vi.fn().mockResolvedValue([null, null]),
    set: vi.fn(),
    del: vi.fn(),
    unlink: vi.fn(),
  };
  const users = { findById: vi.fn().mockResolvedValue({ id: 'u1' }) };
  const limiter = { hit: vi.fn() };
  const service = new SessionService(users as never, store as never, limiter as never);
  return { store, users, limiter, service };
};

describe('SessionService', () => {
  it('sets no refresh cookie unless the user asked to be remembered', async () => {
    const { service } = setup();
    const cookie = memoryCookie();

    await service.start('u1', { remember: false }, cookie);

    expect(cookie.token).toBeUndefined();
  });

  it('authenticate treats a deleted user as a guest, but lets a database failure through', async () => {
    const { service, users } = setup();
    const { accessToken } = await service.start('u1', { remember: false }, memoryCookie());
    const header = `Bearer ${accessToken}`;

    users.findById.mockRejectedValueOnce(new UserNotFoundException());
    expect(await service.authenticate(header)).toBeUndefined();

    const outage = new Error('connect ECONNREFUSED');
    users.findById.mockRejectedValueOnce(outage);
    await expect(service.authenticate(header)).rejects.toBe(outage);
  });

  it('authenticate rejects a missing, malformed or wrongly signed token', async () => {
    const { service } = setup();
    const forged = sign({ userId: 'u1' }, 'other-secret');

    expect(await service.authenticate(undefined)).toBeUndefined();
    expect(await service.authenticate('Bearer nonsense')).toBeUndefined();
    expect(await service.authenticate(`Bearer ${forged}`)).toBeUndefined();
    expect(await service.authenticate(forged)).toBeUndefined();
  });

  it("counts a refresh by IP only once its cookie decrypts, so a guest's page load isn't counted", async () => {
    const { service, limiter } = setup();

    await expect(service.refresh(memoryCookie(), '203.0.113.7')).rejects.toMatchObject({
      extensions: { code: ErrorCode.INVALID_COOKIES },
    });
    expect(limiter.hit).not.toHaveBeenCalled();

    await service.refresh(memoryCookie('a.refresh.token'), '203.0.113.7').catch(() => {});
    expect(limiter.hit).toHaveBeenCalledWith(LIMITS.refreshPerIp, { ip: '203.0.113.7' });
  });
});
