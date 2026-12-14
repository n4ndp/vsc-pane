import type * as vscode from 'vscode';
import { ProtocolFailure, type PaneAddress } from '../domain/protocol';
import type { PaneRegistry } from './panes';
import { processTerminals } from './terminals';

export interface ResolvedPane {
  readonly caller: vscode.Terminal;
  readonly terminal: vscode.Terminal;
  readonly id: number;
  readonly processId: number;
}

// The caller is the terminal running one of the CLI's ancestors; the pane defaults to the caller.
export async function resolvePane(panes: PaneRegistry, { ancestorPids, pane }: PaneAddress): Promise<ResolvedPane> {
  const terminals = await processTerminals();
  const caller = terminals.find(({ processId }) => ancestorPids.includes(processId));
  if (caller === undefined) throw new ProtocolFailure({ code: 'unknown_caller', message: 'vshell is not running in a terminal of this VS Code window' });
  const target = pane === undefined ? caller : terminals.find(({ processId }) => panes.identityOf(processId)?.id === pane);
  const id = target === undefined ? undefined : panes.identityOf(target.processId)?.id;
  if (target === undefined || id === undefined) throw new ProtocolFailure({ code: 'unknown_pane', message: pane === undefined ? 'the calling terminal has no pane id yet' : `there is no pane ${String(pane)}` });
  return { caller: caller.terminal, terminal: target.terminal, id, processId: target.processId };
}
