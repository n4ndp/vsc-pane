import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { ProtocolFailure } from '../../src/domain/protocol';
import { createScreenRegistry } from '../../src/extension/screens';

const size = { columns: 20, rows: 5 };

async function linesOf(registry: ReturnType<typeof createScreenRegistry>, hostPid: number): Promise<string[] | undefined> {
  const screen = registry.screenOf(hostPid);
  await screen?.settled();
  return screen?.recentLines(10);
}

describe('screen registry', () => {
  it('starts a host screen from its snapshot and writes the output its connection streams', async () => {
    const registry = createScreenRegistry();
    const relay = {};
    registry.attach(relay, 10, { ...size, snapshot: 'before\r\n' });
    registry.write(relay, 'after');
    assert.deepEqual(await linesOf(registry, 10), ['before', 'after']);
  });

  it('refuses a second live connection for the same host and ignores its output', async () => {
    const registry = createScreenRegistry();
    const owner = {};
    const intruder = {};
    registry.attach(owner, 10, { ...size, snapshot: 'mine' });
    assert.throws(
      () => {
        registry.attach(intruder, 10, { ...size, snapshot: 'theirs' });
      },
      (error: unknown) => error instanceof ProtocolFailure && error.error.code === 'attach_conflict',
    );
    registry.write(intruder, ' and theirs');
    assert.deepEqual(await linesOf(registry, 10), ['mine']);
  });

  it('keeps the screen after its connection closes and lets the host attach again with a fresh snapshot', async () => {
    const registry = createScreenRegistry();
    const first = {};
    const second = {};
    registry.attach(first, 10, { ...size, snapshot: 'old' });
    registry.release(first);
    assert.deepEqual(await linesOf(registry, 10), ['old']);
    registry.attach(second, 10, { ...size, snapshot: 'new' });
    registry.write(first, ' late');
    assert.deepEqual(await linesOf(registry, 10), ['new']);
  });

  it('resizes the screen of the connection that reports it', () => {
    const registry = createScreenRegistry();
    const relay = {};
    registry.attach(relay, 10, { ...size, snapshot: '' });
    registry.resize(relay, { columns: 100, rows: 30 });
    assert.deepEqual(registry.screenOf(10)?.size(), { columns: 100, rows: 30 });
  });

  it('has no screen for a host that attached without one or that was forgotten', () => {
    const registry = createScreenRegistry();
    const oldRelay = {};
    const relay = {};
    registry.attach(oldRelay, 10, undefined);
    registry.attach(relay, 11, { ...size, snapshot: '' });
    registry.forget(11);
    assert.equal(registry.screenOf(10), undefined);
    assert.equal(registry.screenOf(11), undefined);
  });
});
