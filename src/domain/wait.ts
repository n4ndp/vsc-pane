import { ProtocolFailure } from './protocol';

export interface WaitOptions {
  readonly condition: () => boolean;
  readonly description: string;
  readonly timeoutMs: number;
  readonly refresh: () => Promise<void>;
}

const pollIntervalMs = 50;

export async function waitUntil({ condition, description, timeoutMs, refresh }: WaitOptions): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await refresh();
  while (!condition()) {
    if (Date.now() > deadline) throw new ProtocolFailure({ code: 'timeout', message: `timed out after ${String(timeoutMs)} ms waiting for ${description}` });
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    await refresh();
  }
}

export function settleWithin<Value>(promise: PromiseLike<Value>, description: string, timeoutMs: number): Promise<Value> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ProtocolFailure({ code: 'timeout', message: `timed out after ${String(timeoutMs)} ms waiting for ${description}` }));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
