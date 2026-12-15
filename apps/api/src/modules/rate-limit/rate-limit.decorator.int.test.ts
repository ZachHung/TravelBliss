import { ApolloServer } from '@apollo/server';
import { useBackingServices } from '@integration/backing-services';
import { Arg, buildSchema, Mutation, Query, Resolver } from 'type-graphql';
import { ErrorCode } from '@/core/shared/error-code';
import { RateLimit, RateLimitMiddleware } from './rate-limit.decorator';
import { RateLimiter, type Limit } from './rate-limiter';

const backing = useBackingServices();

const perIp: Limit = {
  name: 'test:ip',
  max: 3,
  windowSeconds: 60,
  key: ({ context }) => context.req.ip,
};
// Counts only calls naming an account; the rest aren't counted at all
const perNamedAccount: Limit = {
  name: 'test:named',
  max: 1,
  windowSeconds: 60,
  key: ({ args }) => (args.account === 'anonymous' ? null : args.account),
};
const perAccount: Limit = {
  name: 'test:account',
  max: 2,
  windowSeconds: 60,
  key: ({ args }) => args.account,
};

@Resolver()
class GuardedResolver {
  @Query(() => Boolean)
  public ok(): boolean {
    return true;
  }

  @RateLimit(perIp, perAccount)
  @Mutation(() => Boolean)
  public signIn(@Arg('account') _account: string): boolean {
    return true;
  }

  @RateLimit(perNamedAccount)
  @Mutation(() => Boolean)
  public refresh(@Arg('account') _account: string): boolean {
    return true;
  }
}

// Real Redis behind a real schema: what counts is each field type-graphql resolves, aliases included
const setup = async () => {
  const middleware = new RateLimitMiddleware(new RateLimiter(backing.redis));
  const schema = await buildSchema({
    resolvers: [GuardedResolver],
    validate: false,
    // Metadata is global: the app's own resolvers, imported by useBackingServices, are checked too
    authChecker: () => true,
    container: { get: (target) => (target === RateLimitMiddleware ? middleware : new target()) },
  });
  // Run as the app runs it: type-graphql and Apollo share Node's graphql, which vitest's own import would not
  const server = new ApolloServer({ schema });
  return async (query: string, ip: string) => {
    const { body } = await server.executeOperation({ query }, { contextValue: { req: { ip } } });
    const errors = body.kind === 'single' ? (body.singleResult.errors ?? []) : [];
    return errors.map(({ extensions }) => extensions?.code);
  };
};

describe('@RateLimit', () => {
  it('counts each aliased field of one request as its own attempt', async () => {
    const run = await setup();

    const result = await run(
      'mutation { a: signIn(account: "a") b: signIn(account: "b") c: signIn(account: "c") d: signIn(account: "d") }',
      '203.0.113.1'
    );

    expect(result).toEqual([ErrorCode.TOO_MANY_ATTEMPTS]);
  });

  it('limits one account across different IPs, and leaves other accounts alone', async () => {
    const run = await setup();
    await run('mutation { signIn(account: "an") }', '203.0.113.1');
    await run('mutation { signIn(account: "an") }', '203.0.113.2');

    expect(await run('mutation { signIn(account: "an") }', '203.0.113.3')).toEqual([
      ErrorCode.TOO_MANY_ATTEMPTS,
    ]);
    expect(await run('mutation { signIn(account: "other") }', '203.0.113.3')).toEqual([]);
  });

  it("doesn't count a call whose limit has no key for it", async () => {
    const run = await setup();
    for (let n = 0; n < 3; n++) {
      expect(await run('mutation { refresh(account: "anonymous") }', '203.0.113.1')).toEqual([]);
    }
    await run('mutation { refresh(account: "an") }', '203.0.113.1');

    expect(await run('mutation { refresh(account: "an") }', '203.0.113.1')).toEqual([
      ErrorCode.TOO_MANY_ATTEMPTS,
    ]);
  });
});
