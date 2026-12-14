import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { VshellApi } from '../../src/extension/activate';

const pollIntervalMs = 50;
// Long enough for a refused split, which waits for the extension's own 15 s timeout.
export const timeoutMs = 25000;

export const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function waitFor(condition: () => boolean, description: string, limitMs = timeoutMs): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
    await pause(pollIntervalMs);
  }
}

// Labels travel as process titles with no-break spaces; tests read them as plain text.
export const nameOf = (terminal: vscode.Terminal): string => terminal.name.replaceAll('\u00a0', ' ');

export function scratchFile(name: string): string {
  const scratch = process.env['VSHELL_E2E_SCRATCH'];
  if (scratch === undefined || scratch === '') throw new Error('VSHELL_E2E_SCRATCH is not set');
  return join(scratch, name);
}

export async function vshellApi(): Promise<VshellApi> {
  const extension = vscode.extensions.getExtension<VshellApi>('n4ndp.vsc-shell');
  assert.ok(extension, 'vsc-shell is installed');
  const api = await extension.activate();
  assert.ok(api, 'vsc-shell exposes its API outside production installs');
  return api;
}

export async function openTerminal(options: vscode.TerminalOptions): Promise<vscode.Terminal> {
  const opened = new Promise<vscode.Terminal>((resolve) => {
    const subscription = vscode.window.onDidOpenTerminal((terminal) => {
      subscription.dispose();
      resolve(terminal);
    });
  });
  vscode.window.createTerminal(options);
  return opened;
}

export async function closeAllTerminals(): Promise<void> {
  vscode.window.terminals.forEach((terminal) => {
    terminal.dispose();
  });
  await waitFor(() => vscode.window.terminals.length === 0, 'all terminals closed');
}

export interface ListedPane {
  readonly id: number;
  readonly label: string;
  readonly location: string;
  readonly column?: number;
  readonly captured: boolean;
  readonly focused: boolean;
}

export interface CommandRun {
  readonly outputName: string;
  readonly limitMs: number;
}

export interface CommandOutput {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: string;
}

// Commands that wait for an agent take longer than the default limit, so the limit is given per command.
export async function runInTerminalWithin(terminal: vscode.Terminal, command: string, { outputName, limitMs }: CommandRun): Promise<CommandOutput> {
  const stdout = scratchFile(`${outputName}.out`);
  const stderr = scratchFile(`${outputName}.err`);
  const status = scratchFile(`${outputName}.status`);
  terminal.sendText(`${command} > '${stdout}' 2> '${stderr}'; echo $? > '${status}'`);
  await waitFor(() => existsSync(status) && readFileSync(status, 'utf8').endsWith('\n'), `"${command}" to finish`, limitMs);
  return { stdout: readFileSync(stdout, 'utf8'), stderr: readFileSync(stderr, 'utf8'), status: readFileSync(status, 'utf8').trim() };
}

export const runInTerminal = (terminal: vscode.Terminal, command: string, outputName: string): Promise<CommandOutput> => runInTerminalWithin(terminal, command, { outputName, limitMs: timeoutMs });

export async function vshellError(caller: vscode.Terminal, args: string, outputName: string): Promise<{ status: string; error: { code: string; message: string } }> {
  const { stdout, stderr, status } = await runInTerminal(caller, `vshell ${args}`, outputName);
  assert.equal(stdout, '', `vshell ${args} printed nothing on stdout`);
  return { status, ...(JSON.parse(stderr) as { error: { code: string; message: string } }) };
}

export const paneIdOf = (terminal: vscode.Terminal): number => Number(/^(\d+)( · |$)/.exec(nameOf(terminal))?.[1] ?? Number.NaN);
export const hasPaneLabel = (terminal: vscode.Terminal): boolean => /^\d+ · /.test(nameOf(terminal));
