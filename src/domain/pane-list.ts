export interface PaneIdentity {
  readonly id: number;
  readonly captured: boolean;
}

export interface TerminalSnapshot {
  readonly name: string;
  readonly processId: number;
  readonly active: boolean;
}

export interface EditorTabSnapshot {
  readonly label: string;
  readonly column: number;
}

export type PaneLocation = { readonly location: 'editor'; readonly column: number } | { readonly location: 'panel' | 'unknown' };

export type PaneDescription = { readonly id: number; readonly label: string; readonly captured: boolean; readonly focused: boolean } & PaneLocation;

export interface PaneListInput {
  readonly terminals: readonly TerminalSnapshot[];
  readonly editorTabs: readonly EditorTabSnapshot[];
  readonly identityOf: (processId: number) => PaneIdentity | undefined;
}

const plainText = (name: string): string => name.replaceAll('\u00a0', ' ');

// The API links a terminal to its editor tab only by label; panel terminals have no tab at all.
export function locationOf(name: string, editorTabs: readonly EditorTabSnapshot[]): PaneLocation {
  const tabs = editorTabs.filter((tab) => tab.label === name);
  const [tab] = tabs;
  if (tab === undefined) return { location: 'panel' };
  return tabs.length === 1 ? { location: 'editor', column: tab.column } : { location: 'unknown' };
}

export function describePanes({ terminals, editorTabs, identityOf }: PaneListInput): PaneDescription[] {
  return terminals.flatMap((terminal) => {
    const identity = identityOf(terminal.processId);
    if (identity === undefined) return [];
    return [{ id: identity.id, label: plainText(terminal.name), ...locationOf(terminal.name, editorTabs), captured: identity.captured, focused: terminal.active }];
  });
}
