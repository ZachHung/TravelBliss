import { sign } from 'jsonwebtoken';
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
  const service = new SessionService(users as never, store as never);
  return { store, users, service };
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
});
