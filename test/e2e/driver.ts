import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { runSuite } from './suite';

const settleDelayMs = 1000;

// Runs inside a second development extension; the launcher reads results.json because `code` returns on reload.
export async function start(scratch: string, profile: string): Promise<void> {
  process.env['VSHELL_E2E_SCRATCH'] = scratch;
  process.env['VSHELL_E2E_PROFILE'] = profile;
  await new Promise((resolve) => setTimeout(resolve, settleDelayMs));
  const outcomes = await runSuite().catch((error: unknown) => [{ name: 'suite', error: String(error) }]);
  if (outcomes === 'reloading') return;
  writeFileSync(join(scratch, 'results.json'), JSON.stringify(outcomes, null, 2));
  await vscode.commands.executeCommand('workbench.action.quit');
}
