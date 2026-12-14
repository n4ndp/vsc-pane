import { createConnection, type Socket } from 'node:net';
import { spawn, type IPty } from 'node-pty';
import { paneLabel, programOf } from '../domain/label';
import { maxLineLength, type HostNotification } from '../domain/protocol';
import { filterTitles } from '../domain/title-filter';
import { createScreen, scrollbackRows, type Screen } from '../emulator/screen';
import { workingDirectory } from '../platform/processes';

const reconnectDelayMs = 1000;
const labelDelayMs = 100;
const hangupExitCode = 129;
// An extension that stops reading must not make the relay buffer without end; it gets a fresh snapshot instead.
const maxUnsentLength = 8 * maxLineLength;

interface Mirror {
  readonly socket: Socket;
  ready: boolean;
  readonly queued: string[];
}

interface RelayState {
  pending: string;
  title: string;
  paneId: number | undefined;
  labelTimer: NodeJS.Timeout | undefined;
  mirror: Mirror | undefined;
}

interface Relay {
  readonly shell: IPty;
  readonly screen: Screen;
  readonly state: RelayState;
  readonly home: string;
}

// VS Code shows the relay's process title as the tab label and keeps only its first word, so spaces become no-break spaces.
function publishLabel(shell: IPty, state: RelayState, home: string): void {
  state.labelTimer = undefined;
  if (state.paneId === undefined) return;
  const label = paneLabel({ id: state.paneId, title: state.title, program: programOf(shell.process), cwd: workingDirectory(shell.pid) ?? '', home });
  process.title = label.replaceAll(' ', '\u00a0');
}

function scheduleLabel(shell: IPty, state: RelayState, home: string): void {
  state.labelTimer ??= setTimeout(() => {
    publishLabel(shell, state, home);
  }, labelDelayMs);
}

interface AttachReply {
  readonly paneId: number | undefined;
  readonly refused: boolean;
}

function readReply(line: string): AttachReply {
  try {
    const reply = JSON.parse(line) as { result?: { paneId?: unknown }; error?: unknown };
    return { paneId: typeof reply.result?.paneId === 'number' ? reply.result.paneId : undefined, refused: reply.error !== undefined };
  } catch {
    return { paneId: undefined, refused: false };
  }
}

const encodeLine = (message: object): string => `${JSON.stringify(message)}\n`;

function report({ state }: Relay, notification: HostNotification): void {
  const mirror = state.mirror;
  if (mirror === undefined) return;
  const line = encodeLine(notification);
  if (!mirror.ready) mirror.queued.push(line);
  else if (mirror.socket.writableLength > maxUnsentLength) mirror.socket.destroy();
  else mirror.socket.write(line);
}

// The scrollback goes with the snapshot when the line still fits; otherwise only the screen, or an empty screen of the same size.
function attachLine({ shell, screen }: Relay): string {
  const line = (snapshot: string): string => encodeLine({ method: 'host.attach', hostPid: process.pid, shellPid: shell.pid, ...screen.size(), snapshot });
  const withScrollback = line(screen.snapshot(scrollbackRows));
  if (withScrollback.length <= maxLineLength) return withScrollback;
  const screenOnly = line(screen.snapshot(0));
  return screenOnly.length <= maxLineLength ? screenOnly : line('');
}

// Output parsed before the snapshot is in it; output that arrives later waits in the queue until the attach is sent.
function sendAttach(relay: Relay, mirror: Mirror): void {
  void relay.screen.whenParsed(() => attachLine(relay)).then((line) => {
    if (mirror.socket.destroyed) return;
    mirror.socket.write(line);
    mirror.queued.splice(0).forEach((line) => mirror.socket.write(line));
    mirror.ready = true;
  });
}

// Only the attach gets a reply; an error means the extension refused this connection, so the relay tries a new one.
function onReplies(socket: Socket, onPaneId: (paneId: number) => void): void {
  let buffered = '';
  socket.setEncoding('utf8');
  socket.on('data', (data: string) => {
    const lines = (buffered + data).split('\n');
    buffered = lines.pop() ?? '';
    lines.map(readReply).forEach(({ paneId, refused }) => {
      if (paneId !== undefined) onPaneId(paneId);
      if (refused) socket.destroy();
    });
  });
}

// The extension may be reloading; the terminal keeps working and the relay attaches again when it is back.
function attachToExtension(relay: Relay, socketPath: string): void {
  const socket = createConnection(socketPath);
  const mirror: Mirror = { socket, ready: false, queued: [] };
  relay.state.mirror = mirror;
  sendAttach(relay, mirror);
  onReplies(socket, (paneId) => {
    relay.state.paneId = paneId;
    publishLabel(relay.shell, relay.state, relay.home);
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    if (relay.state.mirror === mirror) relay.state.mirror = undefined;
    setTimeout(() => {
      attachToExtension(relay, socketPath);
    }, reconnectDelayMs);
  });
}

function innerEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const entries = Object.entries(env).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined);
  return Object.fromEntries(entries);
}

function relayBytes(relay: Relay): void {
  const { shell, screen, state, home } = relay;
  process.stdin.setRawMode(true);
  // setEncoding keeps a character whose bytes arrive in two chunks whole.
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (data: string) => {
    shell.write(data);
  });
  shell.onData((chunk) => {
    const { visible, titles, pending } = filterTitles(state.pending, chunk);
    state.pending = pending;
    state.title = titles.at(-1) ?? state.title;
    process.stdout.write(visible);
    screen.write(chunk);
    report(relay, { method: 'host.output', data: chunk });
    scheduleLabel(shell, state, home);
  });
  process.stdout.on('resize', () => {
    const size = { columns: process.stdout.columns, rows: process.stdout.rows };
    shell.resize(size.columns, size.rows);
    screen.resize(size);
    report(relay, { method: 'host.resize', ...size });
  });
}

function main(env: NodeJS.ProcessEnv): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('vshell-host: must run as the process of a terminal\n');
    process.exit(2);
  }
  const shellEnv = innerEnvironment(env);
  const home = shellEnv['HOME'] ?? '';
  const shell = spawn(shellEnv['SHELL'] ?? '/bin/bash', [], { name: shellEnv['TERM'] ?? 'xterm-256color', cols: process.stdout.columns, rows: process.stdout.rows, cwd: process.cwd(), env: shellEnv });
  const screen = createScreen({ columns: process.stdout.columns, rows: process.stdout.rows, snapshot: '' });
  const relay: Relay = { shell, screen, state: { pending: '', title: '', paneId: undefined, labelTimer: undefined, mirror: undefined }, home };
  relayBytes(relay);
  shell.onExit(({ exitCode }) => process.exit(exitCode));
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) {
    process.on(signal, () => {
      shell.kill('SIGHUP');
      process.exit(hangupExitCode);
    });
  }
  const socketPath = env['VSHELL_SOCKET'];
  if (socketPath === undefined) return;
  attachToExtension(relay, socketPath);
}

main(process.env);
