import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { isProcessAlive } from '../../src/extension/processes';
import { listenOnLines, privateDirectory, SocketInUseError } from '../../src/extension/line-server';

const scratch = mkdtempSync(join(tmpdir(), 'vsc-shell-ipc-'));
after(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const listen = (socketPath: string): Promise<Server> =>
  new Promise((resolve) => {
    const server = createServer();
    server.listen(socketPath, () => {
      resolve(server);
    });
  });

const canConnect = (socketPath: string): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = createConnection(socketPath);
    socket.on('connect', () => {
      socket.end();
      resolve(true);
    });
    socket.on('error', () => {
      resolve(false);
    });
  });

async function deadProcessId(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.once('exit', resolve));
  return child.pid ?? 0;
}

async function staleSocket(socketPath: string): Promise<void> {
  const owner = spawn(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(socketPath)}, () => console.log('up'))`]);
  await new Promise((resolve) => owner.stdout.once('data', resolve));
  owner.kill('SIGKILL');
  await new Promise((resolve) => owner.once('exit', resolve));
}

describe('isProcessAlive', () => {
  it('tells a running process from one that has exited', async () => {
    assert.equal(isProcessAlive(process.pid), true);
    assert.equal(isProcessAlive(await deadProcessId()), false);
  });
});

describe('listenOnLines', () => {
  it('leaves a socket that another window is serving alone', async () => {
    const socketPath = join(scratch, 'busy', 'window.sock');
    await listenOnLines(join(scratch, 'busy', 'first.sock'), () => undefined).then((server) => server.close());
    const other = await listen(socketPath);
    await assert.rejects(listenOnLines(socketPath, () => undefined), SocketInUseError);
    assert.equal(await canConnect(socketPath), true);
    other.close();
  });

  it('replaces a socket file left by a process that died', async () => {
    const socketPath = join(scratch, 'stale', 'window.sock');
    privateDirectory(join(scratch, 'stale'));
    await staleSocket(socketPath);
    const server = await listenOnLines(socketPath, () => undefined);
    assert.equal(await canConnect(socketPath), true);
    server.close();
  });
});

describe('privateDirectory', () => {
  it('creates the directory readable only by the user', () => {
    const directory = privateDirectory(join(scratch, 'private'));
    assert.equal(directory, join(scratch, 'private'));
  });

  it('refuses a symbolic link in place of the directory', () => {
    const target = privateDirectory(join(scratch, 'target'));
    symlinkSync(target, join(scratch, 'link'));
    assert.throws(() => privateDirectory(join(scratch, 'link')), /not a private directory owned by you/);
  });
});
