import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { ProtocolFailure } from '../../src/domain/protocol';
import { waitUntil } from '../../src/domain/wait';

describe('waitUntil', () => {
  it('resolves once the condition holds, refreshing before each check', async () => {
    let refreshes = 0;
    await waitUntil({ condition: () => refreshes >= 3, description: 'three refreshes', timeoutMs: 1000, refresh: () => Promise.resolve(void (refreshes += 1)) });
    assert.equal(refreshes, 3);
  });

  it('fails with a timeout error naming what it waited for', async () => {
    await assert.rejects(
      waitUntil({ condition: () => false, description: 'never', timeoutMs: 120, refresh: () => Promise.resolve() }),
      (error: unknown) => error instanceof ProtocolFailure && error.error.code === 'timeout' && error.error.message === 'timed out after 120 ms waiting for never',
    );
  });
});
