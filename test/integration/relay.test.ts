import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { spawn } from 'node-pty';
import { ancestorPids } from '../../src/platform/processes';

const relayEntry = join(__dirname, '..', '..', 'src', 'host', 'relay.js');
const echoDelayMs = 300;

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

describe('relay', () => {
  it('passes a character split across two input chunks unchanged', async () => {
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== 'VSHELL_SOCKET'));
    const relay = spawn(process.execPath, [relayEntry], { cols: 80, rows: 24, env: { ...env, SHELL: '/bin/cat' } });
    let output = '';
    relay.onData((data) => {
      output += data;
    });
    await pause(echoDelayMs);
    const bytes = Buffer.from('é\n', 'utf8');
    relay.write(bytes.subarray(0, 1));
    await pause(echoDelayMs);
    relay.write(bytes.subarray(1));
    await pause(echoDelayMs);
    relay.kill();
    assert.ok(output.includes('é'), `echoed "é", got ${JSON.stringify(output)}`);
    assert.ok(!output.includes('�'), `no replacement character in ${JSON.stringify(output)}`);
  });
});

describe('relay attach', () => {
  it('reports its own process and the shell it runs', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'vsc-shell-attach-'));
    const socketPath = join(scratch, 'window.sock');
    const attach = new Promise<string>((resolve) => {
      const server = createServer((socket) => {
        socket.setEncoding('utf8');
        socket.once('data', (line: string) => {
          resolve(line);
          server.close();
          socket.destroy();
        });
      });
      server.listen(socketPath);
    });
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const relay = spawn(process.execPath, [relayEntry], { cols: 80, rows: 24, env: { ...env, SHELL: '/bin/cat', VSHELL_SOCKET: socketPath } });
    const message = JSON.parse(await attach) as { method: string; hostPid: number; shellPid: number };
    relay.kill();
    rmSync(scratch, { recursive: true, force: true });
    assert.equal(message.method, 'host.attach');
    assert.equal(message.hostPid, relay.pid);
    assert.equal(ancestorPids(message.shellPid)[1], relay.pid, 'the shell is a child of the relay');
  });
});
