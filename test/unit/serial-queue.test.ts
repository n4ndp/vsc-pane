import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { createSerialQueue } from '../../src/domain/serial-queue';

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('createSerialQueue', () => {
  it('runs a task only after the previous one has finished', async () => {
    const queue = createSerialQueue();
    const events: string[] = [];
    const task = (name: string, milliseconds: number) => async (): Promise<string> => {
      events.push(`start ${name}`);
      await pause(milliseconds);
      events.push(`end ${name}`);
      return name;
    };
    const results = await Promise.all([queue.run(task('slow', 30)), queue.run(task('fast', 1))]);
    assert.deepEqual(results, ['slow', 'fast']);
    assert.deepEqual(events, ['start slow', 'end slow', 'start fast', 'end fast']);
  });

  it('keeps running tasks after one fails', async () => {
    const queue = createSerialQueue();
    const failed = queue.run(() => Promise.reject(new Error('boom')));
    const next = queue.run(() => Promise.resolve('next'));
    await assert.rejects(failed, /boom/);
    assert.equal(await next, 'next');
  });
});
