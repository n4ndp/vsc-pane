import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

interface Keybinding {
  readonly key: string;
  readonly command: string;
  readonly args?: { readonly commands: readonly string[] };
}

interface Manifest {
  readonly contributes: {
    readonly keybindings?: readonly Keybinding[];
    readonly configurationDefaults?: Readonly<Record<string, unknown>>;
  };
}

const repositoryRoot = join(__dirname, '..', '..', '..');
const manifest = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8')) as Manifest;

const newPaneOn = (group: string): Pick<Keybinding, 'command' | 'args'> => ({ command: 'runCommands', args: { commands: [`workbench.action.newGroup${group}`, 'workbench.action.createTerminalEditor'] } });

const herdrBindings: Readonly<Record<string, Pick<Keybinding, 'command' | 'args'>>> = {
  'ctrl+alt+n': { command: 'workbench.action.createTerminalEditor' },
  'ctrl+alt+h': newPaneOn('Left'),
  'ctrl+alt+j': newPaneOn('Below'),
  'ctrl+alt+k': newPaneOn('Above'),
  'ctrl+alt+l': newPaneOn('Right'),
  'alt+h': { command: 'workbench.action.focusLeftGroup' },
  'alt+j': { command: 'workbench.action.focusBelowGroup' },
  'alt+k': { command: 'workbench.action.focusAboveGroup' },
  'alt+l': { command: 'workbench.action.focusRightGroup' },
  'alt+shift+h': { command: 'workbench.action.moveActiveEditorGroupLeft' },
  'alt+shift+j': { command: 'workbench.action.moveActiveEditorGroupDown' },
  'alt+shift+k': { command: 'workbench.action.moveActiveEditorGroupUp' },
  'alt+shift+l': { command: 'workbench.action.moveActiveEditorGroupRight' },
  'ctrl+alt+z': { command: 'workbench.action.toggleMaximizeEditorGroup' },
  'ctrl+alt+x': { command: 'workbench.action.closeActiveEditor' },
};

describe('the extension manifest', () => {
  it('contributes the Herdr-style keybindings with the built-in command ids', () => {
    const contributed = Object.fromEntries((manifest.contributes.keybindings ?? []).map(({ key, command, args }) => [key, args === undefined ? { command } : { command, args }]));
    assert.deepEqual(contributed, herdrBindings);
  });

  it('lets those keybindings skip the shell of a focused terminal by default', () => {
    const skipped = manifest.contributes.configurationDefaults?.['terminal.integrated.commandsToSkipShell'];
    const commands = new Set(Object.values(herdrBindings).map(({ command }) => command));
    assert.deepEqual(skipped, [...commands]);
  });
});
