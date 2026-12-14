import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { VshellApi } from '../../src/extension/activate';

const pollIntervalMs = 50;
export const timeoutMs = 10000;

export const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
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
