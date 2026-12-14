import * as vscode from 'vscode';
import { locationOf, type EditorTabSnapshot, type PaneLocation } from '../domain/pane-list';
import { waitUntil } from '../domain/wait';

export interface ProcessTerminal {
  readonly terminal: vscode.Terminal;
  readonly processId: number;
}

// A focus change caused by a terminal that is still starting can arrive late, so focus must hold for a while.
const focusSettleMs = 400;

export function editorTabs(): EditorTabSnapshot[] {
  return vscode.window.tabGroups.all.flatMap((group) =>
    group.tabs.filter((tab) => tab.input instanceof vscode.TabInputTerminal).map((tab) => ({ label: tab.label, column: group.viewColumn })),
  );
}

export const terminalLocation = (terminal: vscode.Terminal): PaneLocation => locationOf(terminal.name, editorTabs());

export async function processTerminals(): Promise<ProcessTerminal[]> {
  return Promise.all(vscode.window.terminals.map(async (terminal) => ({ terminal, processId: (await terminal.processId) ?? 0 })));
}

function activeTerminalTabLabel(): string | undefined {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  return tab?.input instanceof vscode.TabInputTerminal ? tab.label : undefined;
}

const groupHolds = (group: vscode.TabGroup, label: string): boolean => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTerminal && tab.label === label);

// Group commands follow the focused group, while terminal.show() alone can leave focus in another group.
async function focusGroupHolding(label: string): Promise<void> {
  const groupCount = vscode.window.tabGroups.all.length;
  for (let step = 0; step < groupCount && !groupHolds(vscode.window.tabGroups.activeTabGroup, label); step += 1) {
    await vscode.commands.executeCommand('workbench.action.focusNextGroup');
  }
}

async function focusEditorTerminal(terminal: vscode.Terminal, timeoutMs: number): Promise<void> {
  let focusedSince: number | undefined;
  const settled = (): boolean => {
    focusedSince = activeTerminalTabLabel() === terminal.name ? (focusedSince ?? Date.now()) : undefined;
    return focusedSince !== undefined && Date.now() - focusedSince >= focusSettleMs;
  };
  const refocus = async (): Promise<void> => {
    if (activeTerminalTabLabel() === terminal.name) return;
    await focusGroupHolding(terminal.name);
    terminal.show(false);
  };
  await waitUntil({ condition: settled, description: `focus on "${terminal.name}"`, timeoutMs, refresh: refocus });
}

async function focusPanelTerminal(terminal: vscode.Terminal, timeoutMs: number): Promise<void> {
  terminal.show(false);
  await waitUntil({ condition: () => vscode.window.activeTerminal === terminal, description: `focus on "${terminal.name}"`, timeoutMs, refresh: () => Promise.resolve() });
}

// A terminal whose tab label is shared cannot be told apart from the other tab, so it is only shown.
export async function focusTerminal(terminal: vscode.Terminal, timeoutMs: number): Promise<void> {
  const location = terminalLocation(terminal).location;
  if (location === 'editor') return focusEditorTerminal(terminal, timeoutMs);
  if (location === 'panel') return focusPanelTerminal(terminal, timeoutMs);
  terminal.show(false);
}

export async function closeEmptyActiveGroup(): Promise<void> {
  if (vscode.window.tabGroups.activeTabGroup.tabs.length === 0) await vscode.commands.executeCommand('workbench.action.closeActiveEditorGroup');
}
