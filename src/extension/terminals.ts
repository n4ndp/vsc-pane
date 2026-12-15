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

export const isActiveTerminalTab = (terminal: vscode.Terminal): boolean => activeTerminalTabLabel() === terminal.name;

const groupHolds = (group: vscode.TabGroup, label: string): boolean => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTerminal && tab.label === label);

// Group commands follow the focused group, while terminal.show() alone can leave focus in another group.
async function focusGroupHolding(label: string): Promise<void> {
  const groupCount = vscode.window.tabGroups.all.length;
  for (let step = 0; step < groupCount && !groupHolds(vscode.window.tabGroups.activeTabGroup, label); step += 1) {
    await vscode.commands.executeCommand('workbench.action.focusNextGroup');
  }
}

interface FocusHold {
  readonly isFocused: () => boolean;
  readonly refocus: () => Promise<void>;
  readonly description: string;
}

async function holdFocus({ isFocused, refocus, description }: FocusHold, timeoutMs: number): Promise<void> {
  let focusedSince: number | undefined;
  const settled = (): boolean => {
    focusedSince = isFocused() ? (focusedSince ?? Date.now()) : undefined;
    return focusedSince !== undefined && Date.now() - focusedSince >= focusSettleMs;
  };
  const refocusUnlessFocused = async (): Promise<void> => {
    if (!isFocused()) await refocus();
  };
  await waitUntil({ condition: settled, description, timeoutMs, refresh: refocusUnlessFocused });
}

function editorFocus(terminal: vscode.Terminal): FocusHold {
  return {
    isFocused: () => activeTerminalTabLabel() === terminal.name && vscode.window.activeTerminal === terminal,
    refocus: async () => {
      await focusGroupHolding(terminal.name);
      terminal.show(false);
    },
    description: `focus on "${terminal.name}"`,
  };
}

function panelFocus(terminal: vscode.Terminal): FocusHold {
  return {
    isFocused: () => vscode.window.activeTerminal === terminal,
    refocus: () => {
      terminal.show(false);
      return Promise.resolve();
    },
    description: `focus on "${terminal.name}"`,
  };
}

// A terminal whose tab label is shared cannot be told apart from the other tab, so it is only shown.
export async function focusTerminal(terminal: vscode.Terminal, timeoutMs: number): Promise<void> {
  const location = terminalLocation(terminal).location;
  if (location === 'editor') return holdFocus(editorFocus(terminal), timeoutMs);
  if (location === 'panel') return holdFocus(panelFocus(terminal), timeoutMs);
  terminal.show(false);
}

// A group that autoLockGroups locked stays open when its last tab closes, so it is closed explicitly once empty.
export async function closeGroupWhenEmpty(group: vscode.TabGroup, timeoutMs: number): Promise<void> {
  const isOpen = (): boolean => vscode.window.tabGroups.all.includes(group);
  await waitUntil({ condition: () => !isOpen() || group.tabs.length === 0, description: 'the failed pane to leave its group', timeoutMs, refresh: () => Promise.resolve() });
  if (isOpen()) await vscode.window.tabGroups.close(group);
}
