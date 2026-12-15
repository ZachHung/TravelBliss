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

/** A limit the decorator can count: it knows only the request, so only the client's IP. */
type LimitByIp = Limit & { by: readonly 'ip'[] };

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
    const limits = parentType.getFields()[fieldName].extensions[EXTENSION] as LimitByIp[];
    for (const limit of limits) {
      await this.limiter.hit(limit, { ip: data.context.req.ip });
    }
    return next();
  }
}

/** Limits a query or mutation by the client's IP: `@RateLimit(LIMITS.registerPerIp)`. */
export const RateLimit =
  (...limits: LimitByIp[]): MethodDecorator =>
  (target, propertyKey, descriptor) => {
    Extensions({ [EXTENSION]: limits })(target, propertyKey, descriptor);
    UseMiddleware(RateLimitMiddleware)(target, propertyKey, descriptor);
  };
