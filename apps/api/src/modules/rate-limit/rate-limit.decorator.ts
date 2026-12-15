import {
  Extensions,
  UseMiddleware,
  type MiddlewareInterface,
  type NextFn,
  type ResolverData,
} from 'type-graphql';
import { type Context } from '@/types';
import { Inject, Injectable } from '@/types/inversify';
import { RateLimiter, type Limit } from './rate-limiter';

const EXTENSION = 'rateLimits';

/**
 * Counts each call against every limit of the field it guards, before the resolver runs. type-graphql calls it once
 * per field, so each aliased field of one GraphQL request counts as its own attempt.
 */
@Injectable()
export class RateLimitMiddleware implements MiddlewareInterface<Context> {
  constructor(@Inject(RateLimiter) private readonly limiter: RateLimiter) {}

  public async use(data: ResolverData<Context>, next: NextFn): Promise<unknown> {
    const { parentType, fieldName } = data.info;
    const limits = parentType.getFields()[fieldName].extensions[EXTENSION] as Limit[];
    for (const limit of limits) {
      const key = limit.key(data);
      if (key !== null) {
        await this.limiter.hit(limit, key);
      }
    }
    return next();
  }
}

/** Limits a query or mutation: `@RateLimit(LIMITS.signInPerIp, LIMITS.signInPerAccount)`. */
export const RateLimit =
  (...limits: Limit[]): MethodDecorator =>
  (target, propertyKey, descriptor) => {
    Extensions({ [EXTENSION]: limits })(target, propertyKey, descriptor);
    UseMiddleware(RateLimitMiddleware)(target, propertyKey, descriptor);
  };
