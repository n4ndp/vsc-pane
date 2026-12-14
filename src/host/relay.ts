import { readlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { spawn, type IPty } from 'node-pty';
import { paneLabel, programOf } from '../domain/label';
import { filterTitles } from '../domain/title-filter';

const reconnectDelayMs = 1000;
const labelDelayMs = 100;
const hangupExitCode = 129;

interface RelayState {
  pending: string;
  title: string;
  paneId: number | undefined;
  labelTimer: NodeJS.Timeout | undefined;
}

function shellCwd(shell: IPty): string {
  try {
    return readlinkSync(`/proc/${String(shell.pid)}/cwd`);
  } catch {
    return '';
  }
}

// VS Code shows the relay's process title as the tab label and keeps only its first word, so spaces become no-break spaces.
function publishLabel(shell: IPty, state: RelayState, home: string): void {
  state.labelTimer = undefined;
  if (state.paneId === undefined) return;
  const label = paneLabel({ id: state.paneId, title: state.title, program: programOf(shell.process), cwd: shellCwd(shell), home });
  process.title = label.replaceAll(' ', '\u00a0');
}

function scheduleLabel(shell: IPty, state: RelayState, home: string): void {
  state.labelTimer ??= setTimeout(() => {
    publishLabel(shell, state, home);
  }, labelDelayMs);
}

function readPaneId(line: string): number | undefined {
  try {
    const reply = JSON.parse(line) as { result?: { paneId?: unknown } };
    return typeof reply.result?.paneId === 'number' ? reply.result.paneId : undefined;
  } catch {
    return undefined;
  }
}

// The extension may be reloading; the terminal keeps working and the relay attaches again when it is back.
function attachToExtension(socketPath: string, onPaneId: (paneId: number) => void): void {
  const socket = createConnection(socketPath);
  let buffered = '';
  socket.setEncoding('utf8');
  socket.on('connect', () => socket.write(`${JSON.stringify({ method: 'host.attach', hostPid: process.pid })}\n`));
  socket.on('data', (data: string) => {
    const lines = (buffered + data).split('\n');
    buffered = lines.pop() ?? '';
    lines.map(readPaneId).forEach((paneId) => {
      if (paneId !== undefined) onPaneId(paneId);
    });
  });
  socket.on('error', () => undefined);
  socket.on('close', () => setTimeout(() => {
    attachToExtension(socketPath, onPaneId);
  }, reconnectDelayMs));
}

function innerEnvironment(env: NodeJS.ProcessEnv): Record<string, string> {
  const entries = Object.entries(env).filter((entry): entry is [string, string] => entry[0] !== 'ELECTRON_RUN_AS_NODE' && entry[1] !== undefined);
  return Object.fromEntries(entries);
}

function relayBytes(shell: IPty, state: RelayState, home: string): void {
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
    scheduleLabel(shell, state, home);
  });
  process.stdout.on('resize', () => {
    shell.resize(process.stdout.columns, process.stdout.rows);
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
  const state: RelayState = { pending: '', title: '', paneId: undefined, labelTimer: undefined };
  relayBytes(shell, state, home);
  shell.onExit(({ exitCode }) => process.exit(exitCode));
  for (const signal of ['SIGHUP', 'SIGTERM'] as const) {
    process.on(signal, () => {
      shell.kill('SIGHUP');
      process.exit(hangupExitCode);
    });
  }
  const socketPath = env['VSHELL_SOCKET'];
  if (socketPath === undefined) return;
  attachToExtension(socketPath, (paneId) => {
    state.paneId = paneId;
    publishLabel(shell, state, home);
  });
}

main(process.env);
