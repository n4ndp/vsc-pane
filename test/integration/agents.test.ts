import { strict as assert } from 'node:assert';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { failureOf, openPane as openPaneIn, waitFor, writeFakeAgent, type Pane } from './fake-agent';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vsc-shell-agents-')));
const fakeAgent = writeFakeAgent(scratch);
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const openPane = (t: TestContext): Pane => openPaneIn(t, scratch);

describe('agent states', () => {
  it('reads unknown while the agent starts, then the state its screen shows', async (t) => {
    const pane = openPane(t);
    pane.shell.write(`${process.execPath} ${fakeAgent}\n`);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const screen = pane.screens.screenOf(pane.shell.pid);
    assert.ok(screen);
    assert.deepEqual({ ...pane.agents.read(pane.shell.pid, screen), seq: 0 }, { agent: 'claude', state: 'unknown', rule: 'startup_grace', seq: 0 });
    const ready = await waitFor(pane, ['idle']);
    assert.equal(ready.agent, 'claude');
  });

  it('follows the agent through working and blocked, counting only states after the one given', async (t) => {
    const pane = openPane(t);
    pane.shell.write(`${process.execPath} ${fakeAgent}\n`);
    const ready = await waitFor(pane, ['idle']);
    const nextIdle = waitFor(pane, ['idle'], { afterSeq: ready.seq });
    pane.shell.write('working\r');
    assert.equal((await waitFor(pane, ['working'])).rule, 'osc_title_working');
    pane.shell.write('blocked\r');
    assert.equal((await waitFor(pane, ['blocked'])).state, 'blocked');
    pane.shell.write('idle\r');
    assert.ok((await nextIdle).seq > ready.seq + 1);
  });

  it('fails a wait when the agent exits', async (t) => {
    const pane = openPane(t);
    pane.shell.write(`${process.execPath} ${fakeAgent}\n`);
    await waitFor(pane, ['idle']);
    const blocked = waitFor(pane, ['blocked']);
    pane.shell.write('exit\r');
    assert.equal(await failureOf(blocked), 'agent_exited');
  });

  it('fails a wait when the pane closes, when the client disconnects and after its timeout', async (t) => {
    const pane = openPane(t);
    const closed = waitFor(pane, ['idle']);
    pane.agents.forget(pane.shell.pid);
    assert.equal(await failureOf(closed), 'pane_closed');
    const client = new AbortController();
    const cancelled = waitFor(pane, ['idle'], { signal: client.signal });
    client.abort();
    assert.equal(await failureOf(cancelled), 'cancelled');
    assert.equal(await failureOf(waitFor(pane, ['idle'], { timeoutMs: 200 })), 'timeout');
  });
});
