import { strict as assert } from 'node:assert';
import * as vscode from 'vscode';

interface ContributedKeybinding {
  readonly key: string;
  readonly command: string;
}

// The API has no keybinding lookup, so the loaded manifest stands for the bindings VS Code registered.
function keybindingsSkipTheShellByDefault(): Promise<void> {
  const extension = vscode.extensions.getExtension('n4ndp.vsc-shell');
  assert.ok(extension, 'vsc-shell is installed');
  const manifest = extension.packageJSON as { contributes: { keybindings: readonly ContributedKeybinding[] } };
  const commands = [...new Set(manifest.contributes.keybindings.map(({ command }) => command))];
  assert.equal(manifest.contributes.keybindings.length, 15);
  const skipped = vscode.workspace.getConfiguration('terminal.integrated').inspect<string[]>('commandsToSkipShell')?.defaultValue;
  assert.deepEqual(skipped, commands);
  return Promise.resolve();
}

export const keybindingScenarios = { keybindingsSkipTheShellByDefault };
