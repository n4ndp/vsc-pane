import * as vscode from 'vscode';
import { waitUntil } from '../domain/wait';
import { focusTerminal, isActiveTerminalTab, terminalLocation } from './terminals';

export type FocusTarget =
  | { readonly kind: 'terminal'; readonly terminal: vscode.Terminal }
  | { readonly kind: 'text'; readonly document: vscode.TextDocument; readonly group: vscode.TabGroup }
  | { readonly kind: 'none' };

export interface FocusTracker {
  capture(): FocusTarget;
  restore(target: FocusTarget, timeoutMs: number): Promise<void>;
  dispose(): void;
}

// The API cannot tell a panel terminal from a text editor that holds the focus, since activeTerminal stays set while
// the keyboard is elsewhere; the order of the last focus events tells which of the two took the focus last. Going back
// to the same editor fires no editor change, so typing or clicking in it counts as that editor taking the focus.
const userSelection = new Set([vscode.TextEditorSelectionChangeKind.Keyboard, vscode.TextEditorSelectionChangeKind.Mouse]);

export function createFocusTracker(): FocusTracker {
  let sequence = 0;
  let terminalSequence = 0;
  let textSequence = 0;
  const subscriptions = [
    vscode.window.onDidChangeActiveTerminal(() => {
      terminalSequence = ++sequence;
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      textSequence = ++sequence;
    }),
    vscode.window.onDidChangeTextEditorSelection(({ textEditor, kind }) => {
      if (kind !== undefined && userSelection.has(kind) && textEditor === vscode.window.activeTextEditor) textSequence = ++sequence;
    }),
  ];

  function focusedTerminal(): vscode.Terminal | undefined {
    const terminal = vscode.window.activeTerminal;
    if (terminal === undefined || isActiveTerminalTab(terminal)) return terminal;
    const inPanel = terminalLocation(terminal).location === 'panel';
    return inPanel && (vscode.window.activeTextEditor === undefined || terminalSequence > textSequence) ? terminal : undefined;
  }

  function capture(): FocusTarget {
    const terminal = focusedTerminal();
    if (terminal !== undefined) return { kind: 'terminal', terminal };
    const editor = vscode.window.activeTextEditor;
    if (editor !== undefined) return { kind: 'text', document: editor.document, group: vscode.window.tabGroups.activeTabGroup };
    return { kind: 'none' };
  }

  // A split can insert a group before the editor's group and shift its column, so the column is read at restore time.
  async function restoreText(document: vscode.TextDocument, group: vscode.TabGroup, timeoutMs: number): Promise<void> {
    if (document.isClosed) return;
    const viewColumn = vscode.window.tabGroups.all.includes(group) ? group.viewColumn : vscode.ViewColumn.Active;
    await vscode.window.showTextDocument(document, { viewColumn, preserveFocus: false });
    textSequence = ++sequence;
    const shown = (): boolean => vscode.window.activeTextEditor?.document === document;
    await waitUntil({ condition: shown, description: `focus on ${document.fileName}`, timeoutMs, refresh: () => Promise.resolve() });
  }

  // Restoring a terminal that is already active fires no event, so the restore itself counts as the latest focus.
  async function restore(target: FocusTarget, timeoutMs: number): Promise<void> {
    if (target.kind === 'text') return restoreText(target.document, target.group, timeoutMs);
    if (target.kind === 'none' || !vscode.window.terminals.includes(target.terminal)) return;
    await focusTerminal(target.terminal, timeoutMs);
    terminalSequence = ++sequence;
  }

  return {
    capture,
    restore,
    dispose: () => {
      subscriptions.forEach((subscription) => {
        subscription.dispose();
      });
    },
  };
}

// The focus comes back also when the action fails; a restore that fails then does not replace the action's error.
export async function keepingFocus<Result>(focus: FocusTracker, timeoutMs: number, action: () => Promise<Result>): Promise<Result> {
  const before = focus.capture();
  const result = await action().catch(async (error: unknown) => {
    await focus.restore(before, timeoutMs).catch(() => undefined);
    throw error;
  });
  await focus.restore(before, timeoutMs);
  return result;
}
