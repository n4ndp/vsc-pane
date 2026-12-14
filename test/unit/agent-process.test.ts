import { strict as assert } from 'node:assert';
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { agentNaming, identifyAgent, type ForegroundProcess } from '../../src/domain/agent-process';
import { bundledManifests } from '../../src/domain/manifests/bundled';
import { realPath } from '../../src/platform/processes';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'vsc-shell-agent-')));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const naming = agentNaming(bundledManifests, realPath);
const process = (pid: number, comm: string, argv: readonly string[]): ForegroundProcess => ({ pid, comm, argv });
const agentOf = (...processes: readonly ForegroundProcess[]): string | undefined => identifyAgent({ groupId: processes[0]?.pid ?? 0, processes }, naming);

describe('identifyAgent', () => {
  it('names an agent by its command name, aliases and executable suffix included', () => {
    assert.equal(agentOf(process(10, 'claude', ['claude', '--model', 'haiku'])), 'claude');
    assert.equal(agentOf(process(10, 'antigravity', ['antigravity'])), 'agy');
    assert.equal(agentOf(process(10, 'claude.exe', [])), 'claude');
    assert.equal(agentOf(process(10, 'bash', ['bash'])), undefined);
  });

  it('names a runtime after the script it runs', () => {
    assert.equal(agentOf(process(10, 'node', ['node', '/usr/lib/agents/claude', '--model', 'haiku'])), 'claude');
    assert.equal(agentOf(process(10, 'node', ['node', '-r', 'loader', '--', '"/opt/agy"'])), 'agy');
    assert.equal(agentOf(process(10, 'python3.12', ['python3.12', '-u', 'claude'])), 'claude');
  });

  it('does not name a runtime after code it evaluates or a module it runs', () => {
    assert.equal(agentOf(process(10, 'node', ['node', '-e', 'claude'])), undefined);
    assert.equal(agentOf(process(10, 'node', ['node', '--eval=1', 'claude'])), undefined);
    assert.equal(agentOf(process(10, 'python3', ['python3', '-m', 'claude'])), undefined);
    assert.equal(agentOf(process(10, 'bash', ['bash', '-c', 'claude'])), undefined);
  });

  it('follows a link to the script it runs', () => {
    writeFileSync(join(scratch, 'claude'), '');
    symlinkSync(join(scratch, 'claude'), join(scratch, 'launcher'));
    assert.equal(agentOf(process(10, 'node', ['node', join(scratch, 'launcher')])), 'claude');
    assert.equal(agentOf(process(10, 'node', ['node', join(scratch, 'missing')])), undefined);
  });

  it('falls back to the first word of the command line when the command name is something else', () => {
    assert.equal(agentOf(process(10, 'MainThread', ['/home/user/.local/bin/claude', '--resume'])), 'claude');
    assert.equal(agentOf(process(10, 'MainThread', ['agy --model gemini'])), 'agy');
  });

  it('prefers the group leader, then a script over a program, then the lower pid', () => {
    assert.equal(agentOf(process(10, 'agy', []), process(11, 'claude', [])), 'agy');
    assert.equal(identifyAgent({ groupId: 9, processes: [process(10, 'agy', []), process(11, 'node', ['node', '/opt/claude'])] }, naming), 'claude');
    assert.equal(identifyAgent({ groupId: 9, processes: [process(10, 'agy', []), process(11, 'claude', [])] }, naming), 'agy');
  });
});

describe('identifyAgent with a renamed runtime thread', () => {
  it('recognizes the runtime from argv[0] when its command name is the thread name', () => {
    assert.equal(agentOf(process(10, 'MainThread', ['/usr/bin/node', '/usr/local/bin/claude'])), 'claude');
    assert.equal(agentOf(process(10, 'MainThread', ['/usr/bin/node', '-e', 'claude'])), undefined);
  });
});
