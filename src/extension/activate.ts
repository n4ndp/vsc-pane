import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { encodeError, encodeResult, parseRequest } from '../domain/protocol';
import { listenOnLines } from './line-server';
import { createPaneRegistry, type PaneRegistry } from './panes';

export interface VshellApi {
  readonly socketPath: string;
  relayTerminalOptions(): vscode.TerminalOptions;
}

const socketPathKey = 'vsc-shell.socketPath';
// Node can only grow a process title into the space its arguments already take, so the relay gets spare room.
const titleRoom = `--title-room=${'.'.repeat(160)}`;

let server: Server | undefined;

function socketPathFor(memento: vscode.Memento, env: NodeJS.ProcessEnv): string {
  const stored = memento.get<string>(socketPathKey);
  if (stored !== undefined) return stored;
  const socketPath = join(env['XDG_RUNTIME_DIR'] ?? tmpdir(), 'vsc-shell', `${randomUUID().slice(0, 8)}.sock`);
  void memento.update(socketPathKey, socketPath);
  return socketPath;
}

function handleLine(panes: PaneRegistry): (line: string, reply: (text: string) => void) => void {
  return (line, reply) => {
    const request = parseRequest(line);
    if ('error' in request) {
      reply(encodeError(request.error));
      return;
    }
    if (request.method === 'host.attach') {
      reply(encodeResult({ paneId: panes.attachHost(request.hostPid) }));
      return;
    }
    reply(encodeError({ code: 'internal_error', message: 'pane.list is not implemented yet' }));
  };
}

function releaseClosedPanes(panes: PaneRegistry): vscode.Disposable {
  return vscode.window.onDidCloseTerminal(async (terminal) => {
    const processId = await terminal.processId;
    if (processId !== undefined) panes.releaseProcess(processId);
  });
}

export async function activate(context: vscode.ExtensionContext): Promise<VshellApi> {
  const socketPath = socketPathFor(context.workspaceState, process.env);
  const panes = createPaneRegistry(context.workspaceState);
  server = await listenOnLines(socketPath, handleLine(panes));
  context.environmentVariableCollection.replace('VSHELL_SOCKET', socketPath);
  context.subscriptions.push(releaseClosedPanes(panes));
  const relayEntry = context.asAbsolutePath(join('out', 'src', 'host', 'relay.js'));
  return {
    socketPath,
    relayTerminalOptions: () => ({ shellPath: process.execPath, shellArgs: [relayEntry, titleRoom], env: { ELECTRON_RUN_AS_NODE: '1' } }),
  };
}

export function deactivate(): void {
  server?.close();
  server = undefined;
}
