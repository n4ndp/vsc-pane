import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { closeAllTerminals, nameOf, openTerminal, pause, scratchFile, timeoutMs, vshellApi, waitFor } from './support';

const editor = { viewColumn: vscode.ViewColumn.Active };

async function extensionActivates(): Promise<void> {
  const api = await vshellApi();
  assert.ok(existsSync(api.socketPath), `socket ${api.socketPath} exists`);
}

function profileHasExpectedHome(): Promise<void> {
  const profile = process.env['VSHELL_E2E_PROFILE'];
  const bashrc = readFileSync(join(process.env['HOME'] ?? '', '.bashrc'), 'utf8');
  const stockBashrc = readFileSync('/etc/skel/.bashrc', 'utf8');
  assert.equal(bashrc === stockBashrc, profile === 'clean', `profile ${String(profile)} uses the expected .bashrc`);
  return Promise.resolve();
}

async function relayTerminalShowsPaneId(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  const terminal = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  await waitFor(() => /^\d+ · /.test(nameOf(terminal)), `label with a pane id, last seen "${nameOf(terminal)}"`);
}

async function relayShellRunsCommandsWithSocket(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  const terminal = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  const output = scratchFile('relay-socket.txt');
  terminal.sendText(`printf '%s' "$VSHELL_SOCKET" > '${output}'`);
  await waitFor(() => existsSync(output) && readFileSync(output, 'utf8') !== '', 'the inner shell to write the socket path');
  assert.equal(readFileSync(output, 'utf8'), api.socketPath);
}

async function programTitleReachesLabel(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  const terminal = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  await waitFor(() => /^\d+ · /.test(nameOf(terminal)), 'label with a pane id');
  terminal.sendText(String.raw`printf '\033]0;Fix login bug\007'; sleep 3`);
  await waitFor(() => / · Fix login bug( · |$)/.test(nameOf(terminal)), `label with the program title, last seen "${nameOf(terminal)}"`);
}

// VS Code refreshes terminal profiles at most every 2 s (`@throttle(2000)` on refreshAvailableProfiles).
const profileRefreshThrottleMs = 2500;

const integratedTerminal = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('terminal.integrated');

async function defaultProfileKeepsOtherProfiles(): Promise<void> {
  await integratedTerminal().update('profiles.linux', { 'keep-me': { path: '/bin/sh' } }, vscode.ConfigurationTarget.Global);
  const api = await vshellApi();
  await api.installDefaultProfile();
  const profiles = integratedTerminal().get<Record<string, { path: string; args: string[]; env: Record<string, string> }>>('profiles.linux') ?? {};
  assert.deepEqual(profiles['keep-me'], { path: '/bin/sh' });
  assert.equal(profiles['vsc-shell']?.path, process.execPath);
  assert.equal(profiles['vsc-shell'].env['ELECTRON_RUN_AS_NODE'], '1');
  assert.ok(existsSync(profiles['vsc-shell'].args[0] ?? ''), 'the profile launcher exists');
  assert.equal(integratedTerminal().get('defaultProfile.linux'), 'vsc-shell');
}

async function userOpenedTerminalIsRelayed(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  await api.installDefaultProfile();
  await pause(profileRefreshThrottleMs);
  const opened = new Promise<vscode.Terminal>((resolve) => {
    const subscription = vscode.window.onDidOpenTerminal((terminal) => {
      subscription.dispose();
      resolve(terminal);
    });
  });
  await vscode.commands.executeCommand('workbench.action.createTerminalEditor');
  const terminal = await opened;
  await waitFor(() => /^\d+ · /.test(nameOf(terminal)), 'label with a pane id').catch((error: unknown) => {
    throw new Error(`${String(error)}; name "${nameOf(terminal)}", exit ${JSON.stringify(terminal.exitStatus)}, options ${JSON.stringify(terminal.creationOptions)}`);
  });
}

export type Scenario = () => Promise<void>;

interface ListedPane {
  readonly id: number;
  readonly label: string;
  readonly location: string;
  readonly column?: number;
  readonly captured: boolean;
  readonly focused: boolean;
}

async function runInTerminal(terminal: vscode.Terminal, command: string, outputName: string): Promise<{ stdout: string; stderr: string; status: string }> {
  const stdout = scratchFile(`${outputName}.out`);
  const stderr = scratchFile(`${outputName}.err`);
  const status = scratchFile(`${outputName}.status`);
  terminal.sendText(`${command} > '${stdout}' 2> '${stderr}'; echo $? > '${status}'`);
  await waitFor(() => existsSync(status) && readFileSync(status, 'utf8').endsWith('\n'), `"${command}" to finish`);
  return { stdout: readFileSync(stdout, 'utf8'), stderr: readFileSync(stderr, 'utf8'), status: readFileSync(status, 'utf8').trim() };
}

// Terminals without a relay are numbered once the host attach grace has passed, so the list is polled.
async function listUntilEveryTerminalIsNumbered(caller: vscode.Terminal, outputName: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let listed: ListedPane[] = [];
  for (let attempt = 1; listed.length !== vscode.window.terminals.length; attempt += 1) {
    assert.ok(Date.now() < deadline, `every terminal in pane list: ${String(vscode.window.terminals.length)} terminals, listed ${JSON.stringify(listed)}`);
    const { stdout } = await runInTerminal(caller, 'vshell pane list', `${outputName}-${String(attempt)}`);
    listed = (JSON.parse(stdout) as { panes: ListedPane[] }).panes;
  }
}

async function terminalOpenedBeforeActivationGetsAnId(): Promise<void> {
  const { vshellActive } = JSON.parse(readFileSync(scratchFile('pre-activation.json'), 'utf8')) as { vshellActive: boolean };
  assert.equal(vshellActive, false, 'the terminal was opened before vsc-shell activated');
  const api = await vshellApi();
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  await waitFor(() => hasPaneLabel(caller), 'the caller labelled');
  await listUntilEveryTerminalIsNumbered(caller, 'pre-activation');
}

async function paneListDescribesPanes(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  const other = await openTerminal({ shellPath: '/bin/sh', location: vscode.TerminalLocation.Panel });
  other.show(false);
  await waitFor(() => /^\d+$/.test(nameOf(other)), 'the panel terminal id');
  caller.show(false);
  await waitFor(() => hasPaneLabel(caller) && vscode.window.activeTerminal === caller, 'the caller labelled and focused');
  const { stdout, status } = await runInTerminal(caller, 'vshell pane list', 'pane-list');
  assert.equal(status, '0');
  const { panes } = JSON.parse(stdout) as { panes: ListedPane[] };
  assert.deepEqual(panes, [
    { id: paneIdOf(caller), label: nameOf(caller), location: 'editor', column: 1, captured: true, focused: true },
    { id: paneIdOf(other), label: nameOf(other), location: 'panel', captured: false, focused: false },
  ]);
}

async function unknownCommandIsAUsageError(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  await waitFor(() => hasPaneLabel(caller), 'the caller labelled');
  const { stdout, stderr, status } = await runInTerminal(caller, 'vshell pane explode', 'usage-error');
  assert.equal(status, '2');
  assert.equal(stdout, '');
  assert.deepEqual(JSON.parse(stderr), { error: { code: 'usage', message: 'unknown command "pane explode"; run "vshell --help"' } });
}

const paneIdOf = (terminal: vscode.Terminal): number => Number(/^(\d+)( · |$)/.exec(nameOf(terminal))?.[1] ?? Number.NaN);
const hasPaneLabel = (terminal: vscode.Terminal): boolean => /^\d+ · /.test(nameOf(terminal));

async function openFromDefaultProfile(): Promise<vscode.Terminal> {
  const opened = new Promise<vscode.Terminal>((resolve) => {
    const subscription = vscode.window.onDidOpenTerminal((terminal) => {
      subscription.dispose();
      resolve(terminal);
    });
  });
  await vscode.commands.executeCommand('workbench.action.createTerminalEditor');
  return opened;
}

async function otherProfileTerminalGetsOnlyItsId(): Promise<void> {
  await closeAllTerminals();
  const terminal = await openTerminal({ shellPath: '/bin/sh', location: editor });
  terminal.show(false);
  await waitFor(() => /^\d+$/.test(nameOf(terminal)), `a bare pane id as name, last seen "${nameOf(terminal)}"`);
}

interface ReloadState {
  readonly relayId: number;
  readonly userOpenedId: number;
  readonly processIds: readonly (number | undefined)[];
}

const reloadStatePath = (): string => scratchFile('reload-state.json');
const inputSettleMs = 1000;

async function prepareReload(): Promise<void> {
  await closeAllTerminals();
  const api = await vshellApi();
  const relayed = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  const userOpened = await openFromDefaultProfile();
  const untouchedOther = await openTerminal({ shellPath: '/bin/sh', location: vscode.TerminalLocation.Panel });
  untouchedOther.show(false);
  await waitFor(() => hasPaneLabel(relayed) && hasPaneLabel(userOpened) && /^\d+$/.test(nameOf(untouchedOther)), 'all panes numbered before the reload');
  // VS Code relaunches terminals that never had input when an extension contributes environment variables
  // (terminal.integrated.environmentChangesRelaunch); panes in use are the ones that must keep their ids.
  [relayed, userOpened].forEach((terminal) => {
    terminal.sendText('true');
  });
  await pause(inputSettleMs);
  const state: ReloadState = { relayId: paneIdOf(relayed), userOpenedId: paneIdOf(userOpened), processIds: [await relayed.processId, await userOpened.processId] };
  writeFileSync(reloadStatePath(), JSON.stringify(state));
}

// The reload cancels its own command as it tears the extension host down, so nothing waits for it.
export function reloadWindow(): void {
  vscode.commands.executeCommand('workbench.action.reloadWindow').then(undefined, () => undefined);
}

const readReloadState = (): ReloadState => JSON.parse(readFileSync(reloadStatePath(), 'utf8')) as ReloadState;
const paneWithId = (id: number): vscode.Terminal | undefined => vscode.window.terminals.find((terminal) => paneIdOf(terminal) === id);

async function panesKeepTheirIdsAfterReload(): Promise<void> {
  const { relayId, userOpenedId, processIds } = readReloadState();
  await waitFor(() => paneWithId(relayId) !== undefined && paneWithId(userOpenedId) !== undefined, 'both panes after the reload').catch(async (error: unknown) => {
    const seen = await Promise.all(vscode.window.terminals.map(async (terminal) => `${nameOf(terminal)} pid ${String(await terminal.processId)}`));
    throw new Error(`${String(error)}; expected ids ${String(relayId)}, ${String(userOpenedId)} with pids ${JSON.stringify(processIds)}, seen ${JSON.stringify(seen)}`);
  });
}

async function labelsStayLiveAfterReload(): Promise<void> {
  const { userOpenedId } = readReloadState();
  await waitFor(() => paneWithId(userOpenedId) !== undefined, 'the user-opened pane');
  const terminal = paneWithId(userOpenedId);
  assert.ok(terminal);
  terminal.sendText(String.raw`printf '\033]0;After reload\007'; sleep 3`);
  await waitFor(() => nameOf(terminal).startsWith(`${String(userOpenedId)} · After reload`), `live label after the reload, last seen "${nameOf(terminal)}"`);
}

async function everyTerminalIsListedAfterReload(): Promise<void> {
  const { userOpenedId } = readReloadState();
  await waitFor(() => paneWithId(userOpenedId) !== undefined, 'the user-opened pane');
  const caller = paneWithId(userOpenedId);
  assert.ok(caller);
  await listUntilEveryTerminalIsNumbered(caller, 'after-reload');
}

async function newPaneAfterReloadGetsNewId(): Promise<void> {
  const { relayId, userOpenedId } = readReloadState();
  const api = await vshellApi();
  const terminal = await openTerminal({ ...api.relayTerminalOptions(), location: editor });
  await waitFor(() => hasPaneLabel(terminal), 'label of the new pane');
  assert.ok(paneIdOf(terminal) > Math.max(relayId, userOpenedId), `new id ${String(paneIdOf(terminal))} is above the ids before the reload`);
}

export const afterReloadScenarios: Readonly<Record<string, Scenario>> = {
  panesKeepTheirIdsAfterReload,
  labelsStayLiveAfterReload,
  everyTerminalIsListedAfterReload,
  newPaneAfterReloadGetsNewId,
};

export const scenarios: Readonly<Record<string, Scenario>> = {
  terminalOpenedBeforeActivationGetsAnId,
  defaultProfileKeepsOtherProfiles,
  userOpenedTerminalIsRelayed,
  extensionActivates,
  profileHasExpectedHome,
  relayTerminalShowsPaneId,
  relayShellRunsCommandsWithSocket,
  programTitleReachesLabel,
  otherProfileTerminalGetsOnlyItsId,
  paneListDescribesPanes,
  unknownCommandIsAUsageError,
  prepareReload,
};
