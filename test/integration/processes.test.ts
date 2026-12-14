import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ancestorPids, workingDirectory } from '../../src/platform/processes';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vsc-shell-proc-')));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const processesModule = join(__dirname, '..', '..', 'src', 'platform', 'processes.js');

describe('ancestorPids', () => {
  it('walks from a process up through its parents', async () => {
    const child = spawn('/bin/sh', ['-c', `${JSON.stringify(process.execPath)} -e 'console.log(JSON.stringify(require(${JSON.stringify(processesModule)}).ancestorPids(process.pid)))'; true`], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (data: string) => (output += data));
    await new Promise((resolve) => child.once('exit', resolve));
    const ancestors = JSON.parse(output) as number[];
    assert.equal(ancestors[1], child.pid, 'the shell is the parent of the node process');
    assert.equal(ancestors[2], process.pid, 'the test runner is the parent of the shell');
    assert.ok(!ancestors.includes(1), `init is not listed in ${JSON.stringify(ancestors)}`);
  });

  it('returns nothing for a process that does not exist', () => {
    assert.deepEqual(ancestorPids(2 ** 22 + 1), []);
  });
});

describe('workingDirectory', () => {
  it('reads the current directory of another process', async () => {
    const child = spawn('/bin/sleep', ['5'], { cwd: scratch });
    await new Promise((resolve) => child.once('spawn', resolve));
    assert.equal(workingDirectory(child.pid ?? 0), scratch);
    child.kill();
  });

  it('gives undefined for a process that does not exist', () => {
    assert.equal(workingDirectory(2 ** 22 + 1), undefined);
  });
});
