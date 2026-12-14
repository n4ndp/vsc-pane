import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { createArrivals } from '../../src/domain/arrivals';

describe('arrivals', () => {
  it('wakes every waiter of a key when it arrives', async () => {
    const arrivals = createArrivals<number>();
    const waits = [arrivals.waitFor(7, 1000), arrivals.waitFor(7, 1000)];
    arrivals.arrive(7);
    assert.deepEqual(await Promise.all(waits), [true, true]);
  });

  it('answers false once the time runs out and leaves other keys waiting', async () => {
    const arrivals = createArrivals<number>();
    const late = arrivals.waitFor(7, 20);
    const other = arrivals.waitFor(8, 1000);
    assert.equal(await late, false);
    arrivals.arrive(8);
    assert.equal(await other, true);
  });

  it('ignores an arrival nobody waits for', async () => {
    const arrivals = createArrivals<number>();
    arrivals.arrive(7);
    assert.equal(await arrivals.waitFor(7, 20), false);
  });
});
