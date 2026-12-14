import type * as vscode from 'vscode';
import { assignPaneId, emptyPaneIds, releasePaneId, type PaneIdState } from '../domain/pane-ids';
import type { PaneIdentity } from '../domain/pane-list';

const paneIdsKey = 'vsc-shell.paneIds';

export interface PaneRegistry {
  attachHost(hostPid: number): number;
  attachOtherProcess(processId: number): number;
  waitForHost(processId: number, timeoutMs: number): Promise<boolean>;
  releaseProcess(processId: number): void;
  identityOf(processId: number): PaneIdentity | undefined;
}

const hostKey = (hostPid: number): string => `host:${String(hostPid)}`;
const otherKey = (processId: number): string => `process:${String(processId)}`;

// Ids live in workspace state so relays that survive a window reload keep their numbers.
export function createPaneRegistry(memento: vscode.Memento): PaneRegistry {
  let state = memento.get<PaneIdState>(paneIdsKey) ?? emptyPaneIds;
  const attachedHosts = new Set<number>();
  const hostWaiters = new Map<number, () => void>();
  const save = (next: PaneIdState): void => {
    state = next;
    void memento.update(paneIdsKey, state);
  };
  const assign = (key: string): number => {
    const assignment = assignPaneId(state, key);
    save(assignment.state);
    return assignment.id;
  };
  return {
    attachHost(hostPid) {
      attachedHosts.add(hostPid);
      hostWaiters.get(hostPid)?.();
      return assign(hostKey(hostPid));
    },
    attachOtherProcess: (processId) => assign(otherKey(processId)),
    waitForHost(processId, timeoutMs) {
      if (attachedHosts.has(processId)) return Promise.resolve(true);
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          hostWaiters.delete(processId);
          resolve(false);
        }, timeoutMs);
        hostWaiters.set(processId, () => {
          clearTimeout(timer);
          hostWaiters.delete(processId);
          resolve(true);
        });
      });
    },
    identityOf(processId) {
      const hostId = state.assigned[hostKey(processId)];
      if (hostId !== undefined) return { id: hostId, captured: true };
      const otherId = state.assigned[otherKey(processId)];
      return otherId === undefined ? undefined : { id: otherId, captured: false };
    },
    releaseProcess(processId) {
      attachedHosts.delete(processId);
      save(releasePaneId(releasePaneId(state, hostKey(processId)), otherKey(processId)));
    },
  };
}
