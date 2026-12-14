import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { spawn, type IPty } from 'node-pty';
import { agentNaming } from '../../src/domain/agent-process';
import { bundledManifests } from '../../src/domain/manifests/bundled';
import { ProtocolFailure } from '../../src/domain/protocol';
import { createAgentStates, type AgentStates, type PublishedState } from '../../src/extension/agents';
import { createScreenRegistry, type ScreenRegistry } from '../../src/extension/screens';
import { realPath } from '../../src/platform/processes';

const fixturesDir = join(__dirname, '..', '..', '..', 'test', 'fixtures', 'agents');
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vsc-shell-agents-')));
const fakeAgent = join(scratch, 'claude');
const agentStartMs = 8000;
const columns = 100;
const rows = 30;

// A stand-in for claude: it draws screens captured from the real agent and switches between them on a typed name.
writeFileSync(
  fakeAgent,
  `const screens = ${JSON.stringify({ idle: readFileSync(join(fixturesDir, 'claude-idle-after-answer-user.txt'), 'utf8'), blocked: readFileSync(join(fixturesDir, 'claude-bash-permission-user.txt'), 'utf8') })};
const titles = { idle: '\\u2733 Claude Code', working: '\\u2802 Claude Code', blocked: '\\u2733 Claude Code' };
const show = (name) => process.stdout.write('\\u001b]0;' + titles[name] + '\\u0007\\u001b[2J\\u001b[H' + (screens[name] ?? screens.idle).replace(/\\n/g, '\\r\\n'));
let typed = '';
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  typed += data;
  const lines = typed.split('\\r');
  typed = lines.pop();
  lines.forEach((name) => (name === 'exit' ? process.exit(0) : show(name)));
});
show('idle');
setTimeout(() => process.exit(0), 30000);
`,
);
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

interface Pane {
  readonly shell: IPty;
  readonly agents: AgentStates;
  readonly screens: ScreenRegistry;
}

function openPane(t: TestContext): Pane {
  const shell = spawn('/bin/sh', [], { cols: columns, rows, cwd: scratch, env: { PATH: '/usr/bin:/bin', HOME: scratch } });
  const screens = createScreenRegistry();
  const owner = {};
  screens.attach(owner, shell.pid, { columns, rows, snapshot: '' });
  shell.onData((data) => {
    screens.write(owner, data);
  });
  const agents = createAgentStates({ screens, shellOf: () => shell.pid, manifests: bundledManifests, naming: agentNaming(bundledManifests, realPath) });
  t.after(() => {
    agents.dispose();
    shell.kill();
    screens.forget(shell.pid);
  });
  return { shell, agents, screens };
}

const waitFor = (pane: Pane, accepted: readonly ('idle' | 'working' | 'blocked')[], options: { timeoutMs?: number; afterSeq?: number; signal?: AbortSignal } = {}): Promise<PublishedState> =>
  pane.agents.waitFor(pane.shell.pid, accepted, { timeoutMs: options.timeoutMs ?? agentStartMs, signal: options.signal ?? new AbortController().signal, afterSeq: options.afterSeq ?? 0 });

async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof ProtocolFailure ? error.error.code : String(error);
  }
}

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
