import * as vscode from 'vscode';
import { paneIdOfLabel } from '../domain/label';
import { ProtocolFailure, type Direction, type FocusRequest, type NewTabRequest, type SplitRequest } from '../domain/protocol';
import { createSerialQueue } from '../domain/serial-queue';
import { settleWithin, waitUntil } from '../domain/wait';
import { workingDirectory } from '../platform/processes';
import { keepingFocus, type FocusTracker } from './focus';
import type { PaneRegistry } from './panes';
import { resolvePane, type ResolvedPane } from './targets';
import { closeGroupWhenEmpty, focusTerminal, terminalLocation } from './terminals';

export interface Workbench {
  split(request: SplitRequest): Promise<{ id: number }>;
  newTab(request: NewTabRequest): Promise<{ id: number }>;
  focus(request: FocusRequest): Promise<{ id: number }>;
  settled(): Promise<void>;
}

export interface WorkbenchOptions {
  readonly panes: PaneRegistry;
  readonly focus: FocusTracker;
  readonly relayOptions: () => vscode.TerminalOptions;
  readonly timeoutMs: number;
}

interface PaneOpening {
  readonly location: vscode.TerminalEditorLocationOptions | vscode.TerminalLocation.Panel;
  readonly target: ResolvedPane;
  readonly command: string | undefined;
}

const newGroupCommands: Readonly<Record<Direction, string>> = {
  left: 'workbench.action.newGroupLeft',
  right: 'workbench.action.newGroupRight',
  up: 'workbench.action.newGroupAbove',
  down: 'workbench.action.newGroupBelow',
};

const failure = (code: 'anchor_in_panel' | 'anchor_not_found' | 'internal_error', message: string): ProtocolFailure =>
  new ProtocolFailure({ code, message });

const noRefresh = (): Promise<void> => Promise.resolve();

export function createWorkbench({ panes, focus, relayOptions, timeoutMs }: WorkbenchOptions): Workbench {
  const ui = createSerialQueue();

  function sharedLabelFailure(target: ResolvedPane): ProtocolFailure {
    return failure('anchor_not_found', `pane ${String(target.id)} cannot be found among the tabs: another tab is also labelled "${target.terminal.name}"`);
  }

  // The new pane is ready once its relay has attached and its tab shows the pane id, so it can be found by label.
  async function waitForPane(terminal: vscode.Terminal, inPanel: boolean): Promise<number> {
    const processId = await settleWithin(terminal.processId, 'the new terminal to start its process', timeoutMs);
    if (processId === undefined) throw failure('internal_error', 'the new terminal did not start a process');
    const attachedId = (): number | undefined => {
      const identity = panes.identityOf(processId);
      return identity?.captured === true && paneIdOfLabel(terminal.name) === identity.id ? identity.id : undefined;
    };
    const ready = (): boolean => attachedId() !== undefined && (terminalLocation(terminal).location === 'panel') === inPanel;
    await waitUntil({ condition: ready, description: 'the new pane to attach and show its id', timeoutMs, refresh: noRefresh });
    const id = attachedId();
    if (id === undefined) throw failure('internal_error', 'the new pane lost its id while starting');
    return id;
  }

  async function openPane({ location, target, command }: PaneOpening): Promise<number> {
    const cwd = workingDirectory(panes.shellOf(target.processId));
    const terminal = vscode.window.createTerminal({ ...relayOptions(), ...(cwd === undefined ? {} : { cwd }), location });
    const id = await waitForPane(terminal, location === vscode.TerminalLocation.Panel).catch(async (error: unknown) => {
      terminal.dispose();
      const closed = (): boolean => !vscode.window.terminals.includes(terminal);
      await waitUntil({ condition: closed, description: 'the failed pane to close', timeoutMs, refresh: noRefresh }).catch(() => undefined);
      throw error;
    });
    if (command !== undefined) terminal.sendText(command);
    return id;
  }

  async function split(request: SplitRequest): Promise<{ id: number }> {
    const target = await resolvePane(panes, request);
    const location = terminalLocation(target.terminal).location;
    if (location === 'panel') throw failure('anchor_in_panel', `pane ${String(target.id)} is in the terminal panel; split needs a pane in the editor area`);
    if (location === 'unknown') throw sharedLabelFailure(target);
    await focusTerminal(target.terminal, timeoutMs);
    await vscode.commands.executeCommand(newGroupCommands[request.direction]);
    const newGroup = vscode.window.tabGroups.activeTabGroup;
    const id = await openPane({ location: { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }, target, command: request.command }).catch(async (error: unknown) => {
      await closeGroupWhenEmpty(newGroup, timeoutMs).catch(() => undefined);
      throw error;
    });
    return { id };
  }

  async function newTab(request: NewTabRequest): Promise<{ id: number }> {
    const target = await resolvePane(panes, request);
    const place = terminalLocation(target.terminal);
    if (place.location === 'unknown') throw sharedLabelFailure(target);
    const location = place.location === 'editor' ? { viewColumn: place.column, preserveFocus: true } : vscode.TerminalLocation.Panel;
    // As for split: a terminal that takes focus while the keyboard is in the panel leaves the panel unable to take it back.
    if (place.location === 'editor') await focusTerminal(target.terminal, timeoutMs);
    const id = await openPane({ location, target, command: request.command });
    return { id };
  }

  async function focusPane(request: FocusRequest): Promise<{ id: number }> {
    const target = await resolvePane(panes, request);
    await focusTerminal(target.terminal, timeoutMs);
    return { id: target.id };
  }

  return {
    split: (request) => ui.run(() => keepingFocus(focus, timeoutMs, () => split(request))),
    newTab: (request) => ui.run(() => keepingFocus(focus, timeoutMs, () => newTab(request))),
    focus: (request) => ui.run(() => focusPane(request)),
    settled: () => ui.run(() => Promise.resolve()),
  };
}
