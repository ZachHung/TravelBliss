import { type Context } from '@/types';

// Just enough Redis: keys with get/mget/set/del/unlink and a scanStream that yields matching keys.
export const fakeRedis = () => {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key: string) => data.get(key) ?? null,
    mget: async (...keys: string[]) => keys.map((key) => data.get(key) ?? null),
    expiresAt: new Map<string, number>(),
    async set(key: string, value: string, mode?: string, at?: number) {
      if (mode === 'EXAT' && at) {
        this.expiresAt.set(key, at);
      }
      return data.set(key, value);
    },
    del: async (key: string) => Number(data.delete(key)),
    unlink: async (...keys: string[]) => keys.forEach((key) => data.delete(key)),
    scanStream: ({ match }: { match: string }) =>
      (async function* () {
        const prefix = match.replace(/\*/g, '');
        yield [...data.keys()].filter((key) => key.startsWith(prefix));
      })(),
  };
};

// Records the cookie the service sets, so it can be sent back on the next request.
export const fakeRes = () => {
  const res = { cookies: {} as Record<string, string>, cleared: [] as string[] } as Record<
    string,
    unknown
  > & { cookies: Record<string, string>; cleared: string[] };
  res.options = {} as Record<string, { expires?: Date }>;
  res.cookie = (name: string, value: string, options: { expires?: Date }) => {
    (res.options as Record<string, { expires?: Date }>)[name] = options;
    res.cookies[name] = value;
  };
  res.clearCookie = (name: string, options?: object) => {
    res.cleared.push(name);
    (res.options as Record<string, object | undefined>)[`cleared:${name}`] = options;
  };
  return res;
};
export const ctx = (res: ReturnType<typeof fakeRes>, cookies = {}) =>
  ({ res, req: { cookies } }) as unknown as Context;
