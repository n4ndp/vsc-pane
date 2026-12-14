import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { exposedApi } from '../domain/extension-api';
import { describePanes } from '../domain/pane-list';
import { encodeError, encodeResult, isNotification, parseRequest, ProtocolFailure, type HostAttach, type HostNotification, type ProtocolError, type Request } from '../domain/protocol';
import { listenOnLines, SocketInUseError, type ConnectionHandler, type LineConnection } from './line-server';
import { createPaneRegistry, type PaneRegistry } from './panes';
import { createPaneIo, type PaneIo } from './pane-io';
import { createScreenRegistry, type ScreenRegistry } from './screens';
import { isProcessAlive } from '../platform/processes';
import { editorTabs, processTerminals } from './terminals';
import { createWorkbench, type Workbench } from './workbench';
import { confirmDefaultProfile, installDefaultProfile, refreshInstalledProfile, relayTerminalOptions, writeCliLauncher, writeLauncher, type RelayLaunch } from './relay-launch';

export interface VshellApi {
  readonly socketPath: string;
  relayTerminalOptions(): vscode.TerminalOptions;
  installDefaultProfile(): Promise<void>;
}

const socketPathKey = 'vsc-shell.socketPath';
const hostAttachGraceMs = 2000;
// A relay retries its attach every second, so after a reload its screen is back within this time.
const relayReattachMs = 3000;
const workbenchTimeoutMs = 15000;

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
async function listenForWindow(memento: vscode.Memento, env: NodeJS.ProcessEnv, onConnection: ConnectionHandler): Promise<{ server: Server; socketPath: string }> {
  const stored = memento.get<string>(socketPathKey) ?? newSocketPath(memento, env);
  try {
    return { server: await listenOnLines(stored, onConnection), socketPath: stored };
  } catch (error) {
    if (!(error instanceof SocketInUseError)) throw error;
    const socketPath = newSocketPath(memento, env);
    return { server: await listenOnLines(socketPath, onConnection), socketPath };
  }
}

interface Services {
  readonly panes: PaneRegistry;
  readonly screens: ScreenRegistry;
  readonly workbench: Workbench;
  readonly paneIo: PaneIo;
}

type Answerable = Exclude<Request, HostNotification>;

// The screen is claimed before the id, so a refused attach leaves the pane registry untouched.
function attachHost(request: HostAttach, connection: LineConnection, { panes, screens }: Services): { paneId: number } {
  screens.attach(connection, request.hostPid, request.screen);
  return { paneId: panes.attachHost(request.hostPid, request.shellPid) };
}

async function respond(request: Answerable, connection: LineConnection, services: Services): Promise<unknown> {
  switch (request.method) {
    case 'host.attach':
      return attachHost(request, connection, services);
    case 'pane.list':
      return { panes: await listPanes(services.panes) };
    case 'pane.split':
      return services.workbench.split(request);
    case 'pane.new':
      return services.workbench.newTab(request);
    case 'pane.read':
      return services.paneIo.read(request);
    case 'pane.send-text':
      return services.paneIo.sendText(request);
    case 'pane.send-keys':
      return services.paneIo.sendKeys(request);
  }
}

function notify(notification: HostNotification, connection: LineConnection, screens: ScreenRegistry): void {
  if (notification.method === 'host.output') screens.write(connection, notification.data);
  else screens.resize(connection, notification);
}

const errorOf = (error: unknown): ProtocolError => (error instanceof ProtocolFailure ? error.error : { code: 'internal_error', message: String(error) });

function handleLine(line: string, connection: LineConnection, services: Services): void {
  const request = parseRequest(line);
  if ('error' in request) {
    connection.reply(encodeError(request.error));
    return;
  }
  if (isNotification(request)) {
    notify(request, connection, services.screens);
    return;
  }
  respond(request, connection, services).then(
    (result) => {
      connection.reply(encodeResult(result));
    },
    (error: unknown) => {
      connection.reply(encodeError(errorOf(error)));
    },
  );
}

function handleConnection(services: Services): ConnectionHandler {
  return (connection) => ({
    onLine: (line) => {
      handleLine(line, connection, services);
    },
    onClose: () => {
      services.screens.release(connection);
    },
  });
}

async function listPanes(panes: PaneRegistry): Promise<ReturnType<typeof describePanes>> {
  const terminals = (await processTerminals()).map(({ terminal, processId }) => ({ name: terminal.name, processId, active: vscode.window.activeTerminal === terminal }));
  return describePanes({ terminals, editorTabs: editorTabs(), identityOf: (processId) => panes.identityOf(processId) });
}

// A reload also closes every terminal for this extension host; those panes come back, so their ids stay taken.
function releaseClosedPanes(panes: PaneRegistry, screens: ScreenRegistry): vscode.Disposable {
  return vscode.window.onDidCloseTerminal(async (terminal) => {
    if (terminal.exitStatus?.reason === vscode.TerminalExitReason.Shutdown) return;
    const processId = await terminal.processId;
    if (processId === undefined) return;
    panes.releaseProcess(processId);
    screens.forget(processId);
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
  const storageDir = context.globalStorageUri.fsPath;
  const relayEntry = context.asAbsolutePath(join('out', 'src', 'host', 'relay.js'));
  const launch: RelayLaunch = { executable: process.execPath, launcher: writeLauncher(storageDir, relayEntry) };
  const panes = createPaneRegistry(context.workspaceState, isProcessAlive);
  const screens = createScreenRegistry();
  const workbench = createWorkbench({ panes, relayOptions: () => relayTerminalOptions(launch), timeoutMs: workbenchTimeoutMs });
  const listening = await listenForWindow(context.workspaceState, process.env, handleConnection({ panes, screens, workbench, paneIo: createPaneIo({ panes, screens, reattachMs: relayReattachMs }) }));
  const socketPath = listening.socketPath;
  server = listening.server;
  context.environmentVariableCollection.replace('VSHELL_SOCKET', socketPath);
  const cliBin = writeCliLauncher(storageDir, process.execPath, context.asAbsolutePath(join('out', 'src', 'cli', 'vshell.js')));
  context.environmentVariableCollection.prepend('PATH', `${cliBin}:`);
  await refreshInstalledProfile(launch);
  context.subscriptions.push(
    releaseClosedPanes(panes, screens),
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
