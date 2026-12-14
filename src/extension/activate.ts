import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { exposedApi } from '../domain/extension-api';
import { describePanes } from '../domain/pane-list';
import { encodeError, encodeResult, parseRequest } from '../domain/protocol';
import { listenOnLines, SocketInUseError, type LineHandler } from './line-server';
import { createPaneRegistry, type PaneRegistry } from './panes';
import { isProcessAlive } from '../platform/processes';
import { confirmDefaultProfile, installDefaultProfile, refreshInstalledProfile, relayTerminalOptions, writeCliLauncher, writeLauncher, type RelayLaunch } from './relay-launch';

export interface VshellApi {
  readonly socketPath: string;
  relayTerminalOptions(): vscode.TerminalOptions;
  installDefaultProfile(): Promise<void>;
}

const socketPathKey = 'vsc-shell.socketPath';
const hostAttachGraceMs = 2000;

let server: Server | undefined;

// Without XDG_RUNTIME_DIR the shared temp directory gets a per-user subdirectory, so no other user can own it first.
function socketDirectory(env: NodeJS.ProcessEnv): string {
  const runtimeDir = env['XDG_RUNTIME_DIR'];
  return runtimeDir === undefined || runtimeDir === '' ? join(tmpdir(), `vsc-shell-${String(userInfo().uid)}`) : join(runtimeDir, 'vsc-shell');
}

function newSocketPath(memento: vscode.Memento, env: NodeJS.ProcessEnv): string {
  const socketPath = join(socketDirectory(env), `${randomUUID().slice(0, 8)}.sock`);
  void memento.update(socketPathKey, socketPath);
  return socketPath;
}

// The stored path lets relays find the window again after a reload; if another window serves it, this one moves.
async function listenForWindow(memento: vscode.Memento, env: NodeJS.ProcessEnv, onLine: LineHandler): Promise<{ server: Server; socketPath: string }> {
  const stored = memento.get<string>(socketPathKey) ?? newSocketPath(memento, env);
  try {
    return { server: await listenOnLines(stored, onLine), socketPath: stored };
  } catch (error) {
    if (!(error instanceof SocketInUseError)) throw error;
    const socketPath = newSocketPath(memento, env);
    return { server: await listenOnLines(socketPath, onLine), socketPath };
  }
}

function handleLine(panes: PaneRegistry): (line: string, reply: (text: string) => void) => void {
  return (line, reply) => {
    const request = parseRequest(line);
    if ('error' in request) {
      reply(encodeError(request.error));
      return;
    }
    if (request.method === 'host.attach') {
      reply(encodeResult({ paneId: panes.attachHost(request.hostPid, request.shellPid) }));
      return;
    }
    listPanes(panes).then(
      (list) => {
        reply(encodeResult({ panes: list }));
      },
      (error: unknown) => {
        reply(encodeError({ code: 'internal_error', message: `cannot list panes: ${String(error)}` }));
      },
    );
  };
}

function editorTabs(): { label: string; column: number }[] {
  return vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.filter((tab) => tab.input instanceof vscode.TabInputTerminal).map((tab) => ({ label: tab.label, column: group.viewColumn })),
  );
}

async function listPanes(panes: PaneRegistry): Promise<ReturnType<typeof describePanes>> {
  const terminals = await Promise.all(
    vscode.window.terminals.map(async (terminal) => ({ name: terminal.name, processId: (await terminal.processId) ?? 0, active: vscode.window.activeTerminal === terminal })),
  );
  return describePanes({ terminals, editorTabs: editorTabs(), identityOf: (processId) => panes.identityOf(processId) });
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
async function numberTerminal(panes: PaneRegistry, terminal: vscode.Terminal): Promise<void> {
  const processId = await terminal.processId;
  if (processId === undefined || panes.identityOf(processId) !== undefined || (await panes.waitForHost(processId, hostAttachGraceMs))) return;
  const id = panes.attachOtherProcess(processId);
  if (vscode.window.activeTerminal !== terminal) return;
  await vscode.commands.executeCommand('workbench.action.terminal.renameWithArg', { name: String(id) });
}

// Terminals opened before activation are numbered too, so every terminal of the window has an id.
function numberTerminals(panes: PaneRegistry): vscode.Disposable {
  vscode.window.terminals.forEach((terminal) => void numberTerminal(panes, terminal));
  return vscode.window.onDidOpenTerminal((terminal) => numberTerminal(panes, terminal));
}

export async function activate(context: vscode.ExtensionContext): Promise<VshellApi | undefined> {
  const panes = createPaneRegistry(context.workspaceState, isProcessAlive);
  const listening = await listenForWindow(context.workspaceState, process.env, handleLine(panes));
  const socketPath = listening.socketPath;
  server = listening.server;
  context.environmentVariableCollection.replace('VSHELL_SOCKET', socketPath);
  const storageDir = context.globalStorageUri.fsPath;
  const cliBin = writeCliLauncher(storageDir, process.execPath, context.asAbsolutePath(join('out', 'src', 'cli', 'vshell.js')));
  context.environmentVariableCollection.prepend('PATH', `${cliBin}:`);
  const relayEntry = context.asAbsolutePath(join('out', 'src', 'host', 'relay.js'));
  const launch: RelayLaunch = { executable: process.execPath, launcher: writeLauncher(storageDir, relayEntry) };
  await refreshInstalledProfile(launch);
  context.subscriptions.push(
    releaseClosedPanes(panes),
    numberTerminals(panes),
    vscode.commands.registerCommand('vsc-shell.useAsDefaultProfile', () => confirmDefaultProfile(launch)),
  );
  const api: VshellApi = { socketPath, relayTerminalOptions: () => relayTerminalOptions(launch), installDefaultProfile: () => installDefaultProfile(launch) };
  return exposedApi(api, { production: context.extensionMode === vscode.ExtensionMode.Production });
}

export function deactivate(): void {
  server?.close();
  server = undefined;
}
