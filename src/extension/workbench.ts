import * as vscode from 'vscode';
import { paneIdOfLabel } from '../domain/label';
import { ProtocolFailure, type Direction, type NewTabRequest, type PaneTarget, type SplitRequest } from '../domain/protocol';
import { createSerialQueue } from '../domain/serial-queue';
import { settleWithin, waitUntil } from '../domain/wait';
import { workingDirectory } from '../platform/processes';
import type { PaneRegistry } from './panes';
import { closeGroupWhenEmpty, focusTerminal, processTerminals, terminalLocation } from './terminals';

export interface Workbench {
  split(request: SplitRequest): Promise<{ id: number }>;
  newTab(request: NewTabRequest): Promise<{ id: number }>;
}

export interface WorkbenchOptions {
  readonly panes: PaneRegistry;
  readonly relayOptions: () => vscode.TerminalOptions;
  readonly timeoutMs: number;
}

interface Target {
  readonly caller: vscode.Terminal;
  readonly anchor: vscode.Terminal;
  readonly anchorId: number;
  readonly anchorProcessId: number;
}

interface PaneOpening {
  readonly location: vscode.TerminalEditorLocationOptions | vscode.TerminalLocation.Panel;
  readonly target: Target;
  readonly command: string | undefined;
}

const newGroupCommands: Readonly<Record<Direction, string>> = {
  left: 'workbench.action.newGroupLeft',
  right: 'workbench.action.newGroupRight',
  up: 'workbench.action.newGroupAbove',
  down: 'workbench.action.newGroupBelow',
};

const failure = (code: 'unknown_caller' | 'unknown_pane' | 'anchor_in_panel' | 'anchor_not_found' | 'internal_error', message: string): ProtocolFailure =>
  new ProtocolFailure({ code, message });

const noRefresh = (): Promise<void> => Promise.resolve();

export function createWorkbench({ panes, relayOptions, timeoutMs }: WorkbenchOptions): Workbench {
  const ui = createSerialQueue();

  async function resolveTarget({ ancestorPids, pane }: PaneTarget): Promise<Target> {
    const terminals = await processTerminals();
    const caller = terminals.find(({ processId }) => ancestorPids.includes(processId));
    if (caller === undefined) throw failure('unknown_caller', 'vshell is not running in a terminal of this VS Code window');
    const anchor = pane === undefined ? caller : terminals.find(({ processId }) => panes.identityOf(processId)?.id === pane);
    const anchorId = anchor === undefined ? undefined : panes.identityOf(anchor.processId)?.id;
    if (anchor === undefined || anchorId === undefined) throw failure('unknown_pane', pane === undefined ? 'the calling terminal has no pane id yet' : `there is no pane ${String(pane)}`);
    return { caller: caller.terminal, anchor: anchor.terminal, anchorId, anchorProcessId: anchor.processId };
  }

  function sharedLabelFailure(target: Target): ProtocolFailure {
    return failure('anchor_not_found', `pane ${String(target.anchorId)} cannot be found among the tabs: another tab is also labelled "${target.anchor.name}"`);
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
    const cwd = workingDirectory(panes.shellOf(target.anchorProcessId));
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

  // The request already failed, so a caller that cannot take focus back does not replace that error.
  async function focusAfterFailure(caller: vscode.Terminal): Promise<void> {
    await focusTerminal(caller, timeoutMs).catch(() => undefined);
  }

  async function split(request: SplitRequest): Promise<{ id: number }> {
    const target = await resolveTarget(request);
    const location = terminalLocation(target.anchor).location;
    if (location === 'panel') throw failure('anchor_in_panel', `pane ${String(target.anchorId)} is in the terminal panel; split needs a pane in the editor area`);
    if (location === 'unknown') throw sharedLabelFailure(target);
    await focusTerminal(target.anchor, timeoutMs);
    await vscode.commands.executeCommand(newGroupCommands[request.direction]);
    const newGroup = vscode.window.tabGroups.activeTabGroup;
    const id = await openPane({ location: { viewColumn: vscode.ViewColumn.Active, preserveFocus: true }, target, command: request.command }).catch(async (error: unknown) => {
      await closeGroupWhenEmpty(newGroup, timeoutMs).catch(() => undefined);
      await focusAfterFailure(target.caller);
      throw error;
    });
    await focusTerminal(target.caller, timeoutMs);
    return { id };
  }

  async function newTab(request: NewTabRequest): Promise<{ id: number }> {
    const target = await resolveTarget(request);
    const place = terminalLocation(target.anchor);
    if (place.location === 'unknown') throw sharedLabelFailure(target);
    const location = place.location === 'editor' ? { viewColumn: place.column, preserveFocus: true } : vscode.TerminalLocation.Panel;
    // As for split: a terminal that takes focus while the keyboard is in the panel leaves the panel unable to take it back.
    if (place.location === 'editor') await focusTerminal(target.anchor, timeoutMs);
    const id = await openPane({ location, target, command: request.command }).catch(async (error: unknown) => {
      await focusAfterFailure(target.caller);
      throw error;
    });
    await focusTerminal(target.caller, timeoutMs);
    return { id };
  }

  return {
    split: (request) => ui.run(() => split(request)),
    newTab: (request) => ui.run(() => newTab(request)),
  };
}
