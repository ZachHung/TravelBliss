import dayjs from 'dayjs';
import { sign } from 'jsonwebtoken';
import { ErrorCode } from '@/core/shared/error-code';
import { UserNotFoundException } from '@/modules/user/user.exception';
import { ctx, fakeRes } from './session.fakes';
import { SessionService } from './session.service';

// The rules that don't depend on what Redis does: a stub that stores nothing and finds nothing is enough. What
// Redis keeps (rotation, revocation, expiry) is session.service.int.test.ts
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
    const res = fakeRes();

    await service.start('u1', { remember: false }, ctx(res));

    expect(res.cookies).toEqual({});
  });

  it('authenticate treats a deleted user as a guest, but lets a database failure through', async () => {
    const { service, users } = setup();
    const { accessToken } = await service.start('u1', { remember: false }, ctx(fakeRes()));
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

  it('clears the refresh cookie with the attributes it was set with', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const { service } = setup();
    const res = fakeRes();
    const { accessToken } = await service.start('u1', { remember: true }, ctx(res));

    const out = fakeRes();
    await service.end({
      auth: { user: { id: 'u1' }, token: accessToken, exp: dayjs().add(1, 'hour').unix() },
      req: { cookies: res.cookies },
      res: out,
    } as never);
    vi.unstubAllEnvs();

    const options = out.options as Record<string, object>;
    expect(options['cleared:tb_rf']).toMatchObject({
      sameSite: 'lax',
      secure: true,
      httpOnly: true,
    });
  });

  it('rejects a tampered cookie instead of decrypting it to something else', async () => {
    const { service } = setup();
    const res = fakeRes();
    await service.start('u1', { remember: true }, ctx(res));
    const cookie = res.cookies.tb_rf;
    const flipped = `${cookie.slice(0, -1)}${cookie.endsWith('0') ? '1' : '0'}`;

    await expect(service.refresh(ctx(fakeRes(), { tb_rf: flipped }))).rejects.toMatchObject({
      extensions: { code: ErrorCode.INVALID_COOKIES },
    });
  });
});
