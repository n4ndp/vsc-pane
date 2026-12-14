import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { runSuite } from './suite';

const settleDelayMs = 1000;

// The driver activates eagerly ('*'), before vsc-shell's onStartupFinished, so this terminal exists before vsc-shell runs.
function openTerminalBeforeActivation(scratch: string): void {
  const marker = join(scratch, 'pre-activation.json');
  if (existsSync(marker)) return;
  const vshellActive = vscode.extensions.getExtension('n4ndp.vsc-shell')?.isActive ?? false;
  vscode.window.createTerminal({ shellPath: '/bin/sh', location: vscode.TerminalLocation.Panel });
  writeFileSync(marker, JSON.stringify({ vshellActive }));
}

// Runs inside a second development extension; the launcher reads results.json because `code` returns on reload.
export async function start(scratch: string, profile: string): Promise<void> {
  process.env['VSHELL_E2E_SCRATCH'] = scratch;
  process.env['VSHELL_E2E_PROFILE'] = profile;
  openTerminalBeforeActivation(scratch);
  await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
  const outcomes = await runSuite().catch((error: unknown) => [{ name: 'suite', error: String(error) }]);
  if (outcomes === 'reloading') return;
  writeFileSync(join(scratch, 'results.json'), JSON.stringify(outcomes, null, 2));
  await vscode.commands.executeCommand('workbench.action.quit');
}
