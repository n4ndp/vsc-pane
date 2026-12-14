export interface PaneIdState {
  readonly next: number;
  readonly assigned: Readonly<Record<string, number>>;
}

export interface PaneIdAssignment {
  readonly id: number;
  readonly state: PaneIdState;
}

export const emptyPaneIds: PaneIdState = { next: 1, assigned: {} };

// Ids only grow, so a stale `--pane` number fails instead of reaching a newer terminal.
export function assignPaneId(state: PaneIdState, key: string): PaneIdAssignment {
  const known = state.assigned[key];
  if (known !== undefined) return { id: known, state };
  return { id: state.next, state: { next: state.next + 1, assigned: { ...state.assigned, [key]: state.next } } };
}

export function releasePaneId(state: PaneIdState, key: string): PaneIdState {
  const assigned = Object.fromEntries(Object.entries(state.assigned).filter(([assignedKey]) => assignedKey !== key));
  return { next: state.next, assigned };
}

// Called on activation: panes whose processes are gone are forgotten, while `next` keeps growing.
export function retainPaneIds(state: PaneIdState, keep: (key: string) => boolean): PaneIdState {
  return { next: state.next, assigned: Object.fromEntries(Object.entries(state.assigned).filter(([key]) => keep(key))) };
}
