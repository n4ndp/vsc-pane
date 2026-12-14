import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { encodeError, encodeResult, parseRequest } from '../domain/protocol';
import { listenOnLines } from './line-server';
import { createPaneRegistry, type PaneRegistry } from './panes';
import { confirmDefaultProfile, installDefaultProfile, refreshInstalledProfile, relayTerminalOptions, writeLauncher, type RelayLaunch } from './relay-launch';

export interface VshellApi {
  readonly socketPath: string;
  relayTerminalOptions(): vscode.TerminalOptions;
  installDefaultProfile(): Promise<void>;
}

const socketPathKey = 'vsc-shell.socketPath';
const hostAttachGraceMs = 2000;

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

// A reload also closes every terminal for this extension host; those panes come back, so their ids stay taken.
function releaseClosedPanes(panes: PaneRegistry): vscode.Disposable {
  return vscode.window.onDidCloseTerminal(async (terminal) => {
    if (terminal.exitStatus?.reason === vscode.TerminalExitReason.Shutdown) return;
    const processId = await terminal.processId;
    if (processId !== undefined) panes.releaseProcess(processId);
  });
}

// Terminals of other profiles have no relay to publish a label; they get their bare id while they still have focus.
function labelOtherProfileTerminals(panes: PaneRegistry): vscode.Disposable {
  return vscode.window.onDidOpenTerminal(async (terminal) => {
    const processId = await terminal.processId;
    if (processId === undefined || (await panes.waitForHost(processId, hostAttachGraceMs))) return;
    const id = panes.attachOtherProcess(processId);
    if (vscode.window.activeTerminal !== terminal) return;
    await vscode.commands.executeCommand('workbench.action.terminal.renameWithArg', { name: String(id) });
  });
}

export async function activate(context: vscode.ExtensionContext): Promise<VshellApi> {
  const socketPath = socketPathFor(context.workspaceState, process.env);
  const panes = createPaneRegistry(context.workspaceState);
  server = await listenOnLines(socketPath, handleLine(panes));
  context.environmentVariableCollection.replace('VSHELL_SOCKET', socketPath);
  const relayEntry = context.asAbsolutePath(join('out', 'src', 'host', 'relay.js'));
  const launch: RelayLaunch = { executable: process.execPath, launcher: writeLauncher(context.globalStorageUri.fsPath, relayEntry) };
  await refreshInstalledProfile(launch);
  context.subscriptions.push(
    releaseClosedPanes(panes),
    labelOtherProfileTerminals(panes),
    vscode.commands.registerCommand('vsc-shell.useAsDefaultProfile', () => confirmDefaultProfile(launch)),
  );
  return {
    socketPath,
    relayTerminalOptions: () => relayTerminalOptions(launch),
    installDefaultProfile: () => installDefaultProfile(launch),
  };
}

export function deactivate(): void {
  server?.close();
  server = undefined;
}
