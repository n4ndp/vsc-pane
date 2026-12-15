import { readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { ancestorPids } from '../platform/processes';
import { helpText, parseCommand, standardInputText, typedText, type CliRequest } from './arguments';

// The skill ships inside the extension next to this CLI, so the printed copy always matches its commands.
const skillPath = join(__dirname, '..', '..', '..', 'skills', 'vsc-shell', 'SKILL.md');
const usageExitCode = 2;
const failureExitCode = 1;

function fail(code: string, message: string, exitCode: number): void {
  process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
  process.exitCode = exitCode;
}

// Prints the extension's reply as is: a result goes to stdout, an error envelope to stderr.
function printReply(line: string): void {
  const reply = JSON.parse(line) as { result?: unknown; error?: { code: string; message: string } };
  if (reply.error !== undefined) {
    fail(reply.error.code, reply.error.message, failureExitCode);
    return;
  }
  process.stdout.write(`${JSON.stringify(reply.result, null, 2)}\n`);
}

function request(socketPath: string, payload: CliRequest & { readonly ancestorPids: readonly number[] }): void {
  const socket = createConnection(socketPath);
  let buffered = '';
  let answered = false;
  socket.setEncoding('utf8');
  socket.on('connect', () => socket.write(`${JSON.stringify(payload)}\n`));
  socket.on('data', (data: string) => {
    buffered += data;
    const end = buffered.indexOf('\n');
    if (end === -1) return;
    answered = true;
    printReply(buffered.slice(0, end));
    socket.end();
  });
  socket.on('error', (error) => {
    answered = true;
    fail('not_connected', `cannot reach the vsc-shell extension at ${socketPath}: ${error.message}`, failureExitCode);
  });
  socket.on('close', () => {
    if (!answered) fail('not_connected', 'the vsc-shell extension closed the connection before replying', failureExitCode);
  });
}

async function readStandardInput(): Promise<string> {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += String(chunk);
  return typedText(text);
}

const commandName = (method: string): string => method.replace('.', ' ');

async function withStandardInput(command: CliRequest): Promise<CliRequest | undefined> {
  if ((command.method !== 'pane.send-text' && command.method !== 'pane.prompt') || command.text !== standardInputText) return command;
  const text = await readStandardInput();
  if (text !== '') return { ...command, text };
  fail('usage', `standard input held no text for "${commandName(command.method)} --text -"`, usageExitCode);
  return undefined;
}

async function main(argv: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  const command = parseCommand(argv);
  if ('help' in command) {
    process.stdout.write(helpText);
    return;
  }
  if ('skill' in command) {
    process.stdout.write(readFileSync(skillPath, 'utf8'));
    return;
  }
  if ('error' in command) {
    fail(command.error.code, command.error.message, usageExitCode);
    return;
  }
  const socketPath = env['VSHELL_SOCKET'];
  if (socketPath === undefined || socketPath === '') {
    fail('no_socket', 'VSHELL_SOCKET is not set; run vshell inside a terminal of a VS Code window with vsc-shell active', failureExitCode);
    return;
  }
  const ready = await withStandardInput(command);
  if (ready === undefined) return;
  request(socketPath, { ...ready, ancestorPids: ancestorPids(process.pid) });
}

void main(process.argv.slice(2), process.env);
