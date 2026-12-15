import { type AddressInfo } from 'net';
import express from 'express';
import { cookieOptions, TRUSTED_PROXIES } from './helpers';

describe('cookieOptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('makes production cookies Lax, Secure and httpOnly: web and API share one origin (ADR 0006)', () => {
    vi.stubEnv('NODE_ENV', 'production');

    expect(cookieOptions({ path: '/auth' })).toEqual({
      path: '/auth',
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
    });
  });

  it('drops Secure off production, where the API is plain http on localhost', () => {
    vi.stubEnv('NODE_ENV', 'local');

    expect(cookieOptions({})).toMatchObject({ httpOnly: true, sameSite: 'lax', secure: false });
  });
});

describe('TRUSTED_PROXIES', () => {
  const ipBehind = async (forwardedFor: string) => {
    const server = express()
      .set('trust proxy', TRUSTED_PROXIES)
      .get('/', (req, res) => res.send(req.ip))
      .listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      // The test connects from loopback, as Caddy reaches the API from a private address
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        headers: { 'X-Forwarded-For': forwardedFor },
      });
      return await response.text();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  };

  it('takes the last address that is not a proxy, so a forged leftmost one is ignored', async () => {
    expect(await ipBehind('6.6.6.6, 203.0.113.9, 172.18.0.1')).toBe('203.0.113.9');
  });
});
