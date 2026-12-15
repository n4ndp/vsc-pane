import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const repositoryRoot = join(__dirname, '..', '..', '..');
const cli = join(repositoryRoot, 'out', 'src', 'cli', 'vshell.js');
const withoutSocket = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'VSHELL_SOCKET'));

function vshell(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { env: withoutSocket, encoding: 'utf8' });
  return { status, stdout, stderr };
}

describe('vshell outside a vsc-shell terminal', () => {
  it('prints the bundled skill with --skill', () => {
    assert.deepEqual(vshell('--skill'), { status: 0, stdout: readFileSync(join(repositoryRoot, 'skills', 'vsc-shell', 'SKILL.md'), 'utf8'), stderr: '' });
  });

  it('points agents to the skill at the end of --help', () => {
    const { status, stdout, stderr } = vshell('--help');
    assert.equal(status, 0);
    assert.equal(stderr, '');
    assert.ok(stdout.endsWith('Are you an AI agent? Skip this if the vsc-shell skill is already in your context; otherwise run: vshell --skill\n'), stdout);
  });

  it('still refuses a pane command without a window', () => {
    assert.deepEqual(vshell('pane', 'list'), {
      status: 1,
      stdout: '',
      stderr: '{"error":{"code":"no_socket","message":"VSHELL_SOCKET is not set; run vshell inside a terminal of a VS Code window with vsc-shell active"}}\n',
    });
  });
});
