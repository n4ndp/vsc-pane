import { strict as assert } from 'node:assert';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { spawn, type IPty } from 'node-pty';
import { agentNaming, identifyAgent } from '../../src/domain/agent-process';
import { bundledManifests } from '../../src/domain/manifests/bundled';
import { foregroundJob, realPath } from '../../src/platform/processes';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vsc-shell-foreground-')));
const fakeAgent = join(scratch, 'claude');
// The fake agent ends by itself, so a killed shell does not leave its terminal open behind it.
writeFileSync(fakeAgent, 'setTimeout(() => undefined, 3000);\n');
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const naming = agentNaming(bundledManifests, realPath);
const settleMs = 400;
const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function shellRunning(t: TestContext, command: string | undefined): Promise<IPty> {
  const shell = spawn('/bin/sh', [], { cols: 80, rows: 24, cwd: scratch, env: { PATH: '/usr/bin:/bin', HOME: scratch } });
  t.after(() => {
    shell.kill();
  });
  if (command !== undefined) shell.write(`${command}\n`);
  await pause(settleMs);
  return shell;
}

const agentIn = (shell: IPty): string | undefined => {
  const job = foregroundJob(shell.pid);
  return job === undefined ? undefined : identifyAgent(job, naming);
};

describe('foregroundJob', () => {
  it('finds no agent while the shell waits at its prompt', async (t) => {
    const shell = await shellRunning(t, undefined);
    assert.equal(foregroundJob(shell.pid)?.groupId, shell.pid);
    assert.equal(agentIn(shell), undefined);
  });

  it('finds an agent that a runtime runs in the foreground', async (t) => {
    const shell = await shellRunning(t, `${process.execPath} ${fakeAgent}`);
    const job = foregroundJob(shell.pid);
    assert.notEqual(job?.groupId, shell.pid);
    assert.equal(agentIn(shell), 'claude');
  });

  it('finds an agent that replaced the shell', async (t) => {
    const shell = await shellRunning(t, `exec ${process.execPath} ${fakeAgent}`);
    assert.equal(foregroundJob(shell.pid)?.groupId, shell.pid);
    assert.equal(agentIn(shell), 'claude');
  });

  it('finds no agent once the agent moves to the background', async (t) => {
    const shell = await shellRunning(t, `${process.execPath} ${fakeAgent} &`);
    assert.equal(agentIn(shell), undefined);
  });

  it('finds nothing for a process that does not exist', () => {
    assert.equal(foregroundJob(2 ** 22 + 1), undefined);
  });
});
