import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { closeAllTerminals, nameOf, openTerminal, pause, scratchFile, vshellApi, waitFor } from './support';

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

export const scenarios: Readonly<Record<string, () => Promise<void>>> = {
  defaultProfileKeepsOtherProfiles,
  userOpenedTerminalIsRelayed,
  extensionActivates,
  profileHasExpectedHome,
  relayTerminalShowsPaneId,
  relayShellRunsCommandsWithSocket,
  programTitleReachesLabel,
};
