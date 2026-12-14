import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { spawn, type IPty } from 'node-pty';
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

interface HostLine {
  readonly method: string;
  readonly data?: string;
  readonly snapshot?: string;
  readonly columns?: number;
  readonly rows?: number;
}

interface Mirror {
  readonly socketPath: string;
  readonly lines: HostLine[];
  listen(): void;
  startRelay(): IPty;
}

// A stand-in for the extension that records every line the relay sends; the test's end stops everything it started.
function mirrorFixture(context: TestContext): Mirror {
  const scratch = mkdtempSync(join(tmpdir(), 'vsc-shell-mirror-'));
  const socketPath = join(scratch, 'window.sock');
  const lines: HostLine[] = [];
  const sockets: Socket[] = [];
  const relays: IPty[] = [];
  let server: Server | undefined;
  context.after(() => {
    relays.forEach((relay) => {
      relay.kill();
    });
    sockets.forEach((socket) => socket.destroy());
    server?.close();
    rmSync(scratch, { recursive: true, force: true });
  });
  const record = (socket: Socket): void => {
    let buffered = '';
    sockets.push(socket);
    socket.setEncoding('utf8');
    socket.on('data', (data: string) => {
      const parts = (buffered + data).split('\n');
      buffered = parts.pop() ?? '';
      parts.forEach((line) => lines.push(JSON.parse(line) as HostLine));
    });
  };
  const env = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), SHELL: '/bin/cat', VSHELL_SOCKET: socketPath };
  return {
    socketPath,
    lines,
    listen: () => {
      server = createServer(record).listen(socketPath);
    },
    startRelay: () => {
      const relay = spawn(process.execPath, [relayEntry], { cols: 80, rows: 24, env });
      relays.push(relay);
      return relay;
    },
  };
}

const lineWaitAttempts = 100;
const lineWaitMs = 50;

async function waitForLine(lines: readonly HostLine[], matches: (line: HostLine) => boolean, description: string): Promise<HostLine> {
  for (let attempt = 0; attempt < lineWaitAttempts; attempt += 1) {
    const line = lines.find(matches);
    if (line !== undefined) return line;
    await pause(lineWaitMs);
  }
  throw new Error(`no ${description} among ${JSON.stringify(lines)}`);
}

describe('relay mirror', () => {
  it('streams the shell output and the terminal size after its attach', async (context) => {
    const mirror = mirrorFixture(context);
    mirror.listen();
    const relay = mirror.startRelay();
    const attach = await waitForLine(mirror.lines, (line) => line.method === 'host.attach', 'attach');
    relay.write('mirrored\r');
    await waitForLine(mirror.lines, (line) => line.method === 'host.output' && (line.data ?? '').includes('mirrored'), 'output with the typed text');
    relay.resize(100, 30);
    const resize = await waitForLine(mirror.lines, (line) => line.method === 'host.resize', 'resize');
    assert.deepEqual([attach.columns, attach.rows], [80, 24]);
    assert.equal(mirror.lines[0]?.method, 'host.attach', 'the attach comes before any output');
    assert.deepEqual([resize.columns, resize.rows], [100, 30]);
  });

  it('attaches with a snapshot of the output written while the extension was away', async (context) => {
    const mirror = mirrorFixture(context);
    const relay = mirror.startRelay();
    await pause(echoDelayMs);
    relay.write('written before\r');
    await pause(echoDelayMs);
    mirror.listen();
    const attach = await waitForLine(mirror.lines, (line) => line.method === 'host.attach', 'attach after the extension came back');
    assert.ok((attach.snapshot ?? '').includes('written before'), `snapshot ${JSON.stringify(attach.snapshot)} holds the earlier output`);
  });
});
