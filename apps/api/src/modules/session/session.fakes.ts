import { type Context } from '@/types';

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
