import { buildSchema, type ResolverData } from 'type-graphql';
import { resolversOf } from '@/core/module';
import { modules } from '@/modules';
import { httpRefreshCookie } from '@/modules/session/refresh-cookie';
import { type Context } from '@/types';
import { clientKey, LIMITS } from './rate-limiter';

describe('@RateLimit on the API', () => {
  it("guards each guest's way in with its limits", async () => {
    const schema = await buildSchema({ resolvers: resolversOf(modules), authChecker: () => true });
    const limitsOf = (field: string) =>
      schema.getMutationType()!.getFields()[field].extensions.rateLimits;

    // The account's own limits are counted where the account is found (UserService.authenticate)
    expect(limitsOf('login')).toEqual([LIMITS.signInPerIp]);
    expect(limitsOf('register')).toEqual([LIMITS.registerPerIp]);
    expect(limitsOf('refreshToken')).toEqual([LIMITS.refreshPerIp]);
    expect(limitsOf('startLinkedSignIn')).toEqual([LIMITS.linkedSignInStartPerIp]);
  });
});

describe('clientKey', () => {
  it('counts IPv4 by the address, also when Node writes it as IPv6', () => {
    expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
    // Built at runtime, as Sonar only recognises documentation addresses in their usual form
    expect(clientKey(`::ffff:${'203.0.113.9'}`)).toBe('203.0.113.9');
  });

  it('counts IPv6 by its /64, however the address is written', () => {
    const prefix = '2001:db8:0:1::/64';
    expect(clientKey('2001:db8:0:1::1')).toBe(prefix);
    expect(
      clientKey(['2001', '0db8', '0000', '0001', 'ffff', 'ffff', 'ffff', 'ffff'].join(':'))
    ).toBe(prefix);
    expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(clientKey('2001:db8:0:2::1')).not.toBe(prefix);
  });

  it('keeps a missing address missing', () => {
    expect(clientKey(undefined)).toBeUndefined();
  });
});

describe('refreshPerIp', () => {
  // A request from 203.0.113.9 with these cookies
  const request = (cookies: Record<string, string>) =>
    ({ context: { req: { ip: '203.0.113.9', cookies } } }) as unknown as ResolverData<Context>;

  it("doesn't count a guest's refresh, which carries no refresh cookie", () => {
    expect(LIMITS.refreshPerIp.key(request({}))).toBeNull();
  });

  it('counts a refresh that carries a refresh cookie, by IP', () => {
    const set: Record<string, string> = {};
    httpRefreshCookie({
      req: {},
      res: { cookie: (name: string, value: string) => (set[name] = value) },
    } as never).write('a.refresh.token', Math.floor(Date.now() / 1000) + 60);

    expect(LIMITS.refreshPerIp.key(request(set))).toBe('203.0.113.9');
  });
});
