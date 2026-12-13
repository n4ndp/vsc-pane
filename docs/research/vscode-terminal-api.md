# VS Code terminal API: what an agent can and cannot do

Source: [`vscode.d.ts`](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.d.ts) on `main`, read 2026-12-13.
Status per operation: **verified** (stated in the API), **assumption** (needs a playground test), **gap** (not covered by the stable API).

## Open a terminal in the editor area — verified

`window.createTerminal({ location })` accepts:

- `TerminalLocation.Editor`
- `TerminalEditorLocationOptions { viewColumn, preserveFocus? }`: `viewColumn` creates missing columns up to `Nine`; `ViewColumn.Beside` opens next to the active editor; `preserveFocus: true` keeps the user's focus.
- `TerminalSplitLocationOptions { parentTerminal }`: "split this terminal beside" its parent, in the panel or the editor area.

Limits:

- `viewColumn` only expresses columns. Opening above or below needs the workbench commands `workbench.action.newGroupBelow` / `newGroupAbove`, which act on the focused group.
- **Assumption:** in the editor area, `parentTerminal` creates a new group rather than a tab. Not stated; test it.

## Layout observations — spike 01 (VS Code 1.150.0)

- `ViewColumn.Beside` inserts a new group immediately right of the active group, even when a group already exists there; it does not add a tab to that group.
- `newGroupBelow` followed by `createTerminal` at `ViewColumn.Active` places the terminal in the new lower group.
- `newGroupRight` from an empty editor area leaves an empty group on the left. vsc-pane must decide what splitting means when no terminal exists.
- `window.tabGroups.all` is in creation order. `TabGroup.viewColumn` is the spatial order and is renumbered when a group is inserted.
- `vscode.getEditorLayout` returns a tree without IDs. Its leaves, in depth-first order, match groups sorted by `viewColumn`. Root `orientation: 0` lays groups side by side; a nested node holds groups stacked in the other direction. Confirmed with a nested node in the last column and in a middle column.
- A terminal named by the extension keeps its tab label after the shell sets a title with `printf '\e]0;title\a'`.
- `workbench.editor.autoLockGroups` locks a group when a terminal editor opens as its first editor and more than one group exists. Locked groups are skipped by default, so `createTerminal` at `ViewColumn.Active` from a locked group opens the tab in another, unlocked group. Groups created by a split are locked; the single group created by `Ctrl+Alt+N` with one group open is not.
- The extension API does not expose a group's lock state. `workbench.action.lockEditorGroup`, `unlockEditorGroup`, and `toggleEditorGroupLock` exist and act on the active group.
- Adding a tab to a locked group works with: `terminal.show()` on a terminal of that group, `unlockEditorGroup`, `createTerminal` at `ViewColumn.Active`, `lockEditorGroup`. Observed manually once, then in an automated scenario with tabs added to a nested group and to a side group; both groups stayed locked afterwards (a probe tab created at `ViewColumn.Active` without unlocking landed in another group). The automated scenario waits for each tab to appear before the next step.
- New tabs are inserted right after the group's active tab. `TabGroup.tabs` is in visual order.
- `TabInputTerminal` has no properties. `Tab.label` equals the terminal `name` when the extension sets one. Terminals opened by the user are labelled with the shell name (`bash`), so labels do not identify them.

## Running scenarios against a real VS Code

`code` forwards to an already running instance, which ignores the caller's environment. A separate instance started with `--user-data-dir` and `--extensions-dir` pointing to scratch directories receives the environment, does not touch the user's windows, and can load copies of the user's `settings.json` and `keybindings.json`.

## Send text — verified

`Terminal.sendText(text, shouldExecute?)`.

## Identify each terminal — verified, with a catch

`ExtensionContext.environmentVariableCollection` applies variables to every terminal created afterwards, including the ones the user opens by hand. It is one collection per extension, so every terminal gets the same value: useful for a socket path, not for a per-terminal ID.

Terminals the extension creates can receive their own variables through `TerminalOptions.env`.

**Assumption:** the CLI can find its own terminal by walking its parent processes and matching `Terminal.processId`.

## Read output — partial

`TerminalShellExecution.read()` streams the raw data of one command executed with shell integration. It only includes data written after `read()` is first called. There is no stable way to read a whole terminal buffer: `onDidWriteTerminalData` is not in the stable API.

**Assumption:** launching an interactive agent (`codex`) as a shell-integrated command lets `read()` capture everything it writes while it runs.

## Know when an agent finished answering — gap

`window.onDidEndTerminalShellExecution` fires when a command exits. An interactive agent does not exit after each answer, so the API cannot tell when a turn ends. Candidates: agent hooks that report state, or output inspection. Study how Herdr detects agent state before deciding.
