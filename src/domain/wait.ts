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
