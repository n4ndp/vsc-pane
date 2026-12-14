import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { spawn, type IPty } from 'node-pty';
import { maxLineLength } from '../../src/domain/protocol';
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
  readonly connection: number;
  readonly method: string;
  readonly data?: string;
  readonly snapshot?: string;
  readonly columns?: number;
  readonly rows?: number;
}

interface RelayOptions {
  readonly shell: string;
  readonly columns: number;
  readonly rows: number;
}

interface Mirror {
  readonly lines: HostLine[];
  listen(onConnection?: (socket: Socket, connection: number) => void): void;
  startRelay(options: RelayOptions): IPty;
}

const catRelay: RelayOptions = { shell: '/bin/cat', columns: 80, rows: 24 };
// Output lines are cut short so that a flooding shell does not fill the test's memory.
const recordedDataLength = 4096;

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
    const connection = sockets.length;
    let buffered = '';
    sockets.push(socket);
    socket.setEncoding('utf8');
    socket.on('data', (data: string) => {
      const parts = (buffered + data).split('\n');
      buffered = parts.pop() ?? '';
      parts.forEach((line) => {
        const message = JSON.parse(line) as HostLine;
        lines.push({ ...message, connection, ...(message.data === undefined ? {} : { data: message.data.slice(0, recordedDataLength) }) });
      });
    });
  };
  const env = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), VSHELL_SOCKET: socketPath };
  return {
    lines,
    listen: (onConnection) => {
      server = createServer((socket) => {
        onConnection?.(socket, sockets.length);
        record(socket);
      }).listen(socketPath);
    },
    startRelay: ({ shell, columns, rows }) => {
      const relay = spawn(process.execPath, [relayEntry], { cols: columns, rows, env: { ...env, SHELL: shell } });
      relays.push(relay);
      return relay;
    },
  };
}

const lineWaitMs = 50;
// Long enough for a flooding relay to fill its send buffer and reconnect.
const lineTimeoutMs = 45000;

async function waitForLine(lines: readonly HostLine[], matches: (line: HostLine) => boolean, description: string): Promise<HostLine> {
  const deadline = Date.now() + lineTimeoutMs;
  for (;;) {
    const line = lines.find(matches);
    if (line !== undefined) return line;
    if (Date.now() > deadline) throw new Error(`no ${description} among ${String(lines.length)} lines`);
    await pause(lineWaitMs);
  }
}

// $((1+1)) prints 2 only when the shell runs it, so the typed command line itself never matches.
function runInRelay(relay: IPty, command: string): Promise<void> {
  return new Promise((resolve) => {
    let output = '';
    const subscription = relay.onData((data) => {
      output += data;
      if (!output.includes('finished-2')) return;
      subscription.dispose();
      resolve();
    });
    relay.write(`${command}; echo finished-$((1+1))\r`);
  });
}

// Every cell gets its own colors, so the serialized screen holds a color change per character.
const colorfulRows = (rows: number, columns: number): string =>
  String.raw`awk 'BEGIN{for(r=0;r<${String(rows)};r++){printf "\033[0mR%04d", r; for(c=0;c<${String(columns)};c++) printf "\033[3%d;4%dmx", c%8, (c+3)%8; print "\033[0m"}}'`;

describe('relay mirror', () => {
  it('streams the shell output and the terminal size after its attach', async (context) => {
    const mirror = mirrorFixture(context);
    mirror.listen();
    const relay = mirror.startRelay(catRelay);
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
    const relay = mirror.startRelay(catRelay);
    await pause(echoDelayMs);
    relay.write('written before\r');
    await pause(echoDelayMs);
    mirror.listen();
    const attach = await waitForLine(mirror.lines, (line) => line.method === 'host.attach', 'attach after the extension came back');
    assert.ok((attach.snapshot ?? '').includes('written before'), `snapshot ${JSON.stringify(attach.snapshot)} holds the earlier output`);
  });

  it('closes a refused attach and attaches again on a new connection', async (context) => {
    const mirror = mirrorFixture(context);
    mirror.listen((socket, connection) => {
      if (connection === 0) socket.write('{"error":{"code":"attach_conflict","message":"host is already attached"}}\n');
    });
    mirror.startRelay(catRelay);
    await waitForLine(mirror.lines, (line) => line.method === 'host.attach' && line.connection === 1, 'attach on a second connection');
  });

  it('attaches with the screen alone when the scrollback does not fit in one line', async (context) => {
    const mirror = mirrorFixture(context);
    const relay = mirror.startRelay({ shell: '/bin/sh', columns: 120, rows: 24 });
    await runInRelay(relay, colorfulRows(1100, 110));
    mirror.listen();
    const attach = await waitForLine(mirror.lines, (line) => line.method === 'host.attach', 'attach');
    const { connection, ...sent } = attach;
    assert.equal(connection, 0);
    assert.ok(JSON.stringify(sent).length <= maxLineLength, `attach line of ${String(JSON.stringify(sent).length)} characters fits`);
    assert.ok((attach.snapshot ?? '').includes('R1099'), 'the snapshot holds the screen');
    assert.ok(!(attach.snapshot ?? '').includes('R0100'), 'the snapshot leaves the scrollback out');
  });

  it('attaches without a snapshot when even the screen does not fit in one line', async (context) => {
    const mirror = mirrorFixture(context);
    const relay = mirror.startRelay({ shell: '/bin/sh', columns: 500, rows: 200 });
    await runInRelay(relay, colorfulRows(220, 490));
    mirror.listen();
    const attach = await waitForLine(mirror.lines, (line) => line.method === 'host.attach', 'attach');
    assert.deepEqual([attach.snapshot, attach.columns, attach.rows], ['', 500, 200]);
  });

  it('drops a connection the extension stops reading and attaches again with a fresh snapshot', { timeout: 60000 }, async (context) => {
    const mirror = mirrorFixture(context);
    mirror.listen((socket, connection) => {
      if (connection === 0) socket.pause();
    });
    mirror.startRelay({ shell: '/usr/bin/yes', columns: 80, rows: 24 });
    const attach = await waitForLine(mirror.lines, (line) => line.method === 'host.attach' && line.connection === 1, 'attach on a second connection');
    assert.ok((attach.snapshot ?? '').includes('y'), 'the new attach carries the current screen');
  });
});
