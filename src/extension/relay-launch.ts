import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

export interface RelayLaunch {
  readonly executable: string;
  readonly launcher: string;
}

interface ProfileEntry {
  readonly path: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly icon: string;
}

const profileName = 'vsc-shell';
// Node can only grow a process title into the space its arguments already take, so the relay gets spare room.
const titleRoom = `--title-room=${'.'.repeat(160)}`;
const relayEnvironment = { ELECTRON_RUN_AS_NODE: '1' };

const platformKey = (platform: NodeJS.Platform): string => ({ darwin: 'osx', win32: 'windows' })[platform as string] ?? 'linux';
const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const terminalSettings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration('terminal.integrated');

// Settings point at this stable file, so an extension update only rewrites the file instead of the user's settings.
export function writeLauncher(storageDir: string, relayEntry: string): string {
  mkdirSync(storageDir, { recursive: true });
  const launcher = join(storageDir, 'vshell-host.js');
  writeFileSync(launcher, `require(${JSON.stringify(relayEntry)});\n`);
  return launcher;
}

// Terminals find vshell on PATH; the script runs VS Code's Electron as Node, so no Node install is needed.
export function writeCliLauncher(storageDir: string, executable: string, cliEntry: string): string {
  const binDir = join(storageDir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const script = join(binDir, 'vshell');
  writeFileSync(script, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellQuote(executable)} ${shellQuote(cliEntry)} "$@"\n`);
  chmodSync(script, 0o755);
  return binDir;
}

export function relayTerminalOptions(launch: RelayLaunch): vscode.TerminalOptions {
  return { shellPath: launch.executable, shellArgs: [launch.launcher, titleRoom], env: relayEnvironment };
}

const profileEntry = (launch: RelayLaunch): ProfileEntry => ({ path: launch.executable, args: [launch.launcher, titleRoom], env: relayEnvironment, icon: 'terminal' });

function userProfiles(key: string): Readonly<Record<string, unknown>> {
  return terminalSettings().inspect<Record<string, unknown>>(`profiles.${key}`)?.globalValue ?? {};
}

async function writeProfile(launch: RelayLaunch, key: string): Promise<void> {
  await terminalSettings().update(`profiles.${key}`, { ...userProfiles(key), [profileName]: profileEntry(launch) }, vscode.ConfigurationTarget.Global);
}

// A profile in settings, unlike a contributed one, is a persistent terminal that survives window reloads.
export async function installDefaultProfile(launch: RelayLaunch): Promise<void> {
  const key = platformKey(process.platform);
  await writeProfile(launch, key);
  await terminalSettings().update(`defaultProfile.${key}`, profileName, vscode.ConfigurationTarget.Global);
}

export async function refreshInstalledProfile(launch: RelayLaunch): Promise<void> {
  const key = platformKey(process.platform);
  const installed = userProfiles(key)[profileName];
  if (installed === undefined || JSON.stringify(installed) === JSON.stringify(profileEntry(launch))) return;
  await writeProfile(launch, key);
}

export async function confirmDefaultProfile(launch: RelayLaunch): Promise<void> {
  const accept = 'Use vsc-shell';
  const choice = await vscode.window.showInformationMessage(
    'Make vsc-shell the default terminal profile? New terminals start through the vsc-shell relay, so agents can address them by pane id.',
    { modal: true },
    accept,
  );
  if (choice === accept) await installDefaultProfile(launch);
}
