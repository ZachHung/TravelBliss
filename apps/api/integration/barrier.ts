/**
 * For a race test: each call awaits the returned function at the critical point, and waits there until `count` calls
 * have arrived, so they cross it together instead of one after the other by luck. Gives up after `ms`, because the
 * code under test may rightly keep the others out (a row lock): then the first goes on alone, and the test can't
 * deadlock. Calls arriving after the release pass straight through (a retry).
 */
export const barrier = (count = 2, ms = 500) => {
  let arrived = 0;
  let release!: () => void;
  const allArrived = new Promise<void>((resolve) => (release = resolve));
  return async () => {
    if (++arrived >= count) {
      release();
    }
    await Promise.race([allArrived, new Promise((resolve) => setTimeout(resolve, ms))]);
  };
};
