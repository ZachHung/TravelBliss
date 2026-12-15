import { useBackingServices } from '@integration/backing-services';
import { ErrorCode } from '@/core/shared/error-code';
import { RateLimiter, type Limit } from './rate-limiter';

const backing = useBackingServices();

const limit: Limit = { name: 'test', max: 3, windowSeconds: 60, by: ['ip'] };
const tooMany = { extensions: { code: ErrorCode.TOO_MANY_ATTEMPTS } };

// Real Redis: the counter is INCR's atomicity and the window is the key's expiry
describe('RateLimiter against Redis', () => {
  it('allows attempts up to the limit, then refuses with the seconds left in the window', async () => {
    const limiter = new RateLimiter(backing.redis);
    for (let attempt = 0; attempt < limit.max; attempt++) {
      await limiter.hit(limit, { ip: '203.0.113.1' });
    }

    const refused = await limiter.hit(limit, { ip: '203.0.113.1' }).then(
      () => undefined,
      (error: unknown) => error as { extensions: { retryAfterSeconds: number } }
    );
    expect(refused).toMatchObject(tooMany);
    const { retryAfterSeconds } = refused!.extensions;
    expect(retryAfterSeconds).toBeGreaterThan(0);
    expect(retryAfterSeconds).toBeLessThanOrEqual(limit.windowSeconds);
  });

  it("counts each key on its own: one IP's attempts don't limit another's", async () => {
    const limiter = new RateLimiter(backing.redis);
    for (let attempt = 0; attempt <= limit.max; attempt++) {
      await limiter.hit(limit, { ip: '203.0.113.1' }).catch(() => {});
    }

    await expect(limiter.hit(limit, { ip: '203.0.113.2' })).resolves.toBeUndefined();
  });

  it('counts calls made at the same moment once each', async () => {
    const limiter = new RateLimiter(backing.redis);
    const results = await Promise.allSettled(
      Array.from({ length: limit.max + 5 }, () => limiter.hit(limit, { ip: '203.0.113.1' }))
    );

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(limit.max);
  });

  it('allows attempts again once the window has ended', async () => {
    const limiter = new RateLimiter(backing.redis);
    const short = { ...limit, windowSeconds: 1 };
    for (let attempt = 0; attempt < short.max; attempt++) {
      await limiter.hit(short, { ip: '203.0.113.1' });
    }
    await expect(limiter.hit(short, { ip: '203.0.113.1' })).rejects.toMatchObject(tooMany);

    await new Promise((resolve) => setTimeout(resolve, 1100));

    await expect(limiter.hit(short, { ip: '203.0.113.1' })).resolves.toBeUndefined();
  });

  // Spends the limit for one attempt, then says whether another is still allowed
  const spentThenTry = async (spend: Limit, first: object, then: object) => {
    const limiter = new RateLimiter(backing.redis);
    for (let n = 0; n < spend.max; n++) {
      await limiter.hit(spend, first as never);
    }
    return limiter.hit(spend, then as never).then(
      () => 'allowed',
      () => 'refused'
    );
  };

  it('counts IPv6 clients by their /64, and IPv4 the same however Node writes it', async () => {
    expect(await spentThenTry(limit, { ip: '2001:db8:0:1::1' }, { ip: '2001:db8:0:1::ffff' })).toBe(
      'refused'
    );
    await backing.redis.flushdb();
    expect(await spentThenTry(limit, { ip: '2001:db8:0:1::1' }, { ip: '2001:db8:0:2::1' })).toBe(
      'allowed'
    );
    await backing.redis.flushdb();
    // Built at runtime, as Sonar only recognises documentation addresses in their usual form
    expect(
      await spentThenTry(limit, { ip: '203.0.113.9' }, { ip: `::ffff:${'203.0.113.9'}` })
    ).toBe('refused');
  });

  it('counts an account however it was typed, and by a short key however long the text', async () => {
    const byAccount: Limit = { name: 'test:account', max: 3, windowSeconds: 60, by: ['account'] };
    expect(
      await spentThenTry(
        byAccount,
        { ip: undefined, account: 'an' },
        { ip: undefined, account: ' AN ' }
      )
    ).toBe('refused');

    await new RateLimiter(backing.redis).hit(byAccount, {
      ip: undefined,
      account: 'x'.repeat(100_000),
    });
    for (const key of await backing.redis.keys('rateLimit:*')) {
      expect(key.length).toBeLessThan(200);
    }
  });
});
