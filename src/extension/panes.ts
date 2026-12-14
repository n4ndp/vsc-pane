import type * as vscode from 'vscode';
import { assignPaneId, emptyPaneIds, releasePaneId, retainPaneIds, type PaneIdState } from '../domain/pane-ids';
import type { PaneIdentity } from '../domain/pane-list';

const paneIdsKey = 'vsc-shell.paneIds';

export interface PaneRegistry {
  attachHost(hostPid: number, shellPid: number | undefined): number;
  attachOtherProcess(processId: number): number;
  waitForHost(processId: number, timeoutMs: number): Promise<boolean>;
  releaseProcess(processId: number): void;
  identityOf(processId: number): PaneIdentity | undefined;
  shellOf(processId: number): number;
}

const hostKey = (hostPid: number): string => `host:${String(hostPid)}`;
const otherKey = (processId: number): string => `process:${String(processId)}`;
const processIdOfKey = (key: string): number => Number(key.slice(key.indexOf(':') + 1));

// Ids live in workspace state so relays that survive a window reload keep their numbers; ids of processes
// that ended while no close event could fire (a quit or a crash) are dropped so a reused pid cannot inherit them.
export function createPaneRegistry(memento: vscode.Memento, isAlive: (processId: number) => boolean): PaneRegistry {
  let state = retainPaneIds(memento.get<PaneIdState>(paneIdsKey) ?? emptyPaneIds, (key) => isAlive(processIdOfKey(key)));
  const attachedHosts = new Map<number, number | undefined>();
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
    attachHost(hostPid, shellPid) {
      attachedHosts.set(hostPid, shellPid);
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
    // A relay's working directory is its inner shell's; any other terminal process is the shell itself.
    shellOf: (processId) => attachedHosts.get(processId) ?? processId,
    releaseProcess(processId) {
      attachedHosts.delete(processId);
      save(releasePaneId(releasePaneId(state, hostKey(processId)), otherKey(processId)));
    },
  };
}
