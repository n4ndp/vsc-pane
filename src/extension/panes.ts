import type * as vscode from 'vscode';
import { assignPaneId, emptyPaneIds, releasePaneId, type PaneIdState } from '../domain/pane-ids';

const paneIdsKey = 'vsc-shell.paneIds';

export interface PaneRegistry {
  attachHost(hostPid: number): number;
  releaseProcess(processId: number): void;
}

const hostKey = (hostPid: number): string => `host:${String(hostPid)}`;

// Ids live in workspace state so relays that survive a window reload keep their numbers.
export function createPaneRegistry(memento: vscode.Memento): PaneRegistry {
  let state = memento.get<PaneIdState>(paneIdsKey) ?? emptyPaneIds;
  const save = (next: PaneIdState): void => {
    state = next;
    void memento.update(paneIdsKey, state);
  };
  return {
    attachHost(hostPid) {
      const assignment = assignPaneId(state, hostKey(hostPid));
      save(assignment.state);
      return assignment.id;
    },
    releaseProcess(processId) {
      save(releasePaneId(state, hostKey(processId)));
    },
  };
}
