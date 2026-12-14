import { strict as assert } from 'node:assert';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import type { WaitCondition } from '../../src/domain/protocol';
import type { PublishedState } from '../../src/extension/agents';
import { submitPrompt } from '../../src/extension/prompt';
import { failureOf, openPane, waitFor, writeFakeAgent, type Pane } from './fake-agent';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vsc-shell-prompt-')));
const fakeAgent = writeFakeAgent(scratch);
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

async function idleAgent(t: TestContext): Promise<Pane> {
  const pane = openPane(t, scratch);
  pane.shell.write(`${process.execPath} ${fakeAgent}\n`);
  await waitFor(pane, ['idle']);
  return pane;
}

interface PromptSettings {
  readonly wait?: WaitCondition;
  readonly signal?: AbortSignal;
}

function prompt(pane: Pane, text: string, { wait, signal = new AbortController().signal }: PromptSettings = {}): Promise<PublishedState> {
  const screen = pane.screens.screenOf(pane.shell.pid);
  assert.ok(screen, 'the pane has a screen');
  const write = (data: string): void => {
    pane.shell.write(data);
  };
  return submitPrompt(pane.agents, { hostPid: pane.shell.pid, id: 1, screen, write }, { text, wait, signal });
}

const screenText = (pane: Pane): string => pane.screens.screenOf(pane.shell.pid)?.recentLines(40).join('\n') ?? '';

describe('submitPrompt', () => {
  it('pastes the prompt, presses Enter and waits for the turn it started', async (t) => {
    const pane = await idleAgent(t);
    const before = await waitFor(pane, ['idle']);
    const answered = await prompt(pane, 'hello world', { wait: { until: ['idle', 'blocked'], timeoutMs: 20000 } });
    assert.equal(answered.state, 'idle');
    assert.ok(answered.seq > before.seq + 1, 'the idle that ends the wait comes after working');
    assert.match(screenText(pane), /answered: hello world \(bracketed\)/);
  });

  it('removes a paste end marker inside the prompt, so the rest is not typed as keys', async (t) => {
    const pane = await idleAgent(t);
    await prompt(pane, 'a\u001b[201~b', { wait: { until: ['idle'], timeoutMs: 20000 } });
    assert.match(screenText(pane), /answered: ab \(bracketed\)/);
  });

  it('returns the state after Enter without --wait', async (t) => {
    const pane = await idleAgent(t);
    const submitted = await prompt(pane, 'no wait');
    assert.equal(submitted.agent, 'claude');
    assert.equal((await waitFor(pane, ['working'], { afterSeq: submitted.seq - 1 })).state, 'working');
  });

  it('refuses a working, blocked, starting or missing agent', async (t) => {
    const pane = await idleAgent(t);
    pane.shell.write('working\r');
    await waitFor(pane, ['working']);
    assert.equal(await failureOf(prompt(pane, 'busy')), 'agent_busy');
    pane.shell.write('blocked\r');
    await waitFor(pane, ['blocked']);
    assert.equal(await failureOf(prompt(pane, 'blocked')), 'agent_blocked');
    const fresh = openPane(t, scratch);
    assert.equal(await failureOf(prompt(fresh, 'nobody')), 'agent_not_ready');
    fresh.shell.write(`${process.execPath} ${fakeAgent}\n`);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await failureOf(prompt(fresh, 'starting')), 'agent_not_ready');
  });

  it('does not press Enter when the agent exits during the pause after the paste', async (t) => {
    const pane = await idleAgent(t);
    assert.equal(await failureOf(prompt(pane, 'quit')), 'agent_exited');
  });

  it('does not press Enter when the client disconnects during the pause after the paste', async (t) => {
    const pane = await idleAgent(t);
    const client = new AbortController();
    const submitted = prompt(pane, 'cancelled prompt', { signal: client.signal });
    setTimeout(() => {
      client.abort();
    }, 100);
    assert.equal(await failureOf(submitted), 'cancelled');
    assert.equal(await failureOf(waitFor(pane, ['working'], { timeoutMs: 1500 })), 'timeout');
  });

  it('reports a prompt that shows no work within 5 s, and a timeout shorter than that window', async (t) => {
    const pane = await idleAgent(t);
    assert.equal(await failureOf(prompt(pane, 'ignore', { wait: { until: ['idle'], timeoutMs: 1000 } })), 'timeout');
    assert.equal(await failureOf(prompt(pane, 'ignore', { wait: { until: ['idle'], timeoutMs: 20000 } })), 'agent_prompt_stalled');
  });
});
