import { useBackingServices } from '@integration/backing-services';
import { ErrorCode } from '@/core/shared/error-code';
import { RateLimiter } from './rate-limiter';

const backing = useBackingServices();

const limit = { name: 'test', max: 3, windowSeconds: 60 };
const tooMany = { extensions: { code: ErrorCode.TOO_MANY_ATTEMPTS } };

// Real Redis: the counter is INCR's atomicity and the window is the key's expiry
describe('RateLimiter against Redis', () => {
  it('allows attempts up to the limit, then refuses with the seconds left in the window', async () => {
    const limiter = new RateLimiter(backing.redis);
    for (let attempt = 0; attempt < limit.max; attempt++) {
      await limiter.hit(limit, '203.0.113.1');
    }

    const refused = await limiter.hit(limit, '203.0.113.1').then(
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
      await limiter.hit(limit, '203.0.113.1').catch(() => {});
    }

    await expect(limiter.hit(limit, '203.0.113.2')).resolves.toBeUndefined();
  });

  it('counts calls made at the same moment once each', async () => {
    const limiter = new RateLimiter(backing.redis);
    const results = await Promise.allSettled(
      Array.from({ length: limit.max + 5 }, () => limiter.hit(limit, '203.0.113.1'))
    );

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(limit.max);
  });

  it('allows attempts again once the window has ended', async () => {
    const limiter = new RateLimiter(backing.redis);
    const short = { ...limit, windowSeconds: 1 };
    for (let attempt = 0; attempt < short.max; attempt++) {
      await limiter.hit(short, '203.0.113.1');
    }
    await expect(limiter.hit(short, '203.0.113.1')).rejects.toMatchObject(tooMany);

    await new Promise((resolve) => setTimeout(resolve, 1100));

    await expect(limiter.hit(short, '203.0.113.1')).resolves.toBeUndefined();
  });
});
