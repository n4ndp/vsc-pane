import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { activeTabLabel, groupOf, openCaller, paneWithId, resetEditorArea, vshell } from './split-scenarios';
import { hasPaneLabel, nameOf, openTerminal, paneIdOf, pause, runInTerminal, scratchFile, vshellApi, vshellError, waitFor, type ListedPane } from './support';

// A focus change caused by a terminal that is still starting arrives late, so focus is checked after a while.
const focusHoldCheckMs = 800;

async function openPanelPane(): Promise<vscode.Terminal> {
  const api = await vshellApi();
  const panel = await openTerminal({ ...api.relayTerminalOptions(), location: vscode.TerminalLocation.Panel });
  await waitFor(() => hasPaneLabel(panel), 'the panel pane labelled');
  return panel;
}

async function openEditorPaneBeside(): Promise<vscode.Terminal> {
  const api = await vshellApi();
  const pane = await openTerminal({ ...api.relayTerminalOptions(), location: { viewColumn: vscode.ViewColumn.Beside } });
  await waitFor(() => hasPaneLabel(pane), 'the editor pane labelled');
  return pane;
}

async function focusPane(terminal: vscode.Terminal): Promise<void> {
  terminal.show(false);
  await waitFor(() => vscode.window.activeTerminal === terminal, `focus on ${nameOf(terminal)}`);
  await pause(focusHoldCheckMs);
}

const textTabUri = (): string | undefined => {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputText ? input.uri.toString() : undefined;
};

const columnsHolding = (document: vscode.TextDocument): number[] =>
  vscode.window.tabGroups.all.flatMap((group) => group.tabs.filter((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === document.uri.toString()).map(() => group.viewColumn));

async function focusTextEditor(name: string): Promise<vscode.TextDocument> {
  // A saved file leaves no dirty editor that would hold the window open at quit.
  const file = scratchFile(name);
  writeFileSync(file, 'focus probe\n');
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
  await waitFor(() => textTabUri() === document.uri.toString(), 'the text editor focused');
  return document;
}

async function assertTextEditorFocused(document: vscode.TextDocument, after: string): Promise<void> {
  await pause(focusHoldCheckMs);
  assert.equal(textTabUri(), document.uri.toString(), `the text editor keeps the focus after ${after}, active tab is "${String(activeTabLabel())}"`);
  assert.equal(vscode.window.activeTextEditor?.document, document, `the text editor is active after ${after}`);
  assert.equal(columnsHolding(document).length, 1, `the file stays in one group after ${after}, seen in columns ${JSON.stringify(columnsHolding(document))}`);
}

async function assertEditorPaneFocused(terminal: vscode.Terminal, after: string): Promise<void> {
  await pause(focusHoldCheckMs);
  assert.equal(activeTabLabel(), terminal.name, `pane ${nameOf(terminal)} keeps the focus after ${after}`);
  assert.equal(vscode.window.activeTerminal, terminal, `pane ${nameOf(terminal)} is the active terminal after ${after}`);
}

async function assertPanelPaneFocused(terminal: vscode.Terminal, after: string): Promise<void> {
  await pause(focusHoldCheckMs);
  assert.equal(vscode.window.activeTerminal, terminal, `panel pane ${nameOf(terminal)} keeps the focus after ${after}, active is "${String(vscode.window.activeTerminal?.name)}"`);
}

async function splitAndNewKeepTextEditorFocus(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const document = await focusTextEditor('focus-text.txt');
  await vshell(caller, 'pane split --direction down', 'focus-text-split');
  await assertTextEditorFocused(document, 'pane split');
  await vshell(caller, 'pane new', 'focus-text-new');
  await assertTextEditorFocused(document, 'pane new');
  const panel = await openPanelPane();
  const focused = await focusTextEditor('focus-text-panel.txt');
  await vshell(caller, `pane new --pane ${String(paneIdOf(panel))}`, 'focus-text-new-panel');
  await assertTextEditorFocused(focused, 'pane new in the panel');
}

// A split that inserts a group before the text editor shifts the editor's column, so the focus goes back to its group.
async function splitKeepsTextEditorInItsOwnGroup(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const document = await focusTextEditor('focus-shift.txt');
  const group = vscode.window.tabGroups.activeTabGroup;
  await vshell(caller, 'pane split --direction right', 'focus-shift-split');
  await assertTextEditorFocused(document, 'a split that shifts the editor column');
  assert.equal(vscode.window.tabGroups.activeTabGroup, group, 'the focus is back in the group of the text editor');
}

// Going back from a panel pane to the same text editor fires no active-editor change; moving the cursor there does.
async function newKeepsTextEditorFocusAfterAVisitToThePanel(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const document = await focusTextEditor('focus-visit.txt');
  const panel = await openPanelPane();
  await focusPane(panel);
  await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  await waitFor(() => textTabUri() === document.uri.toString(), 'the text editor focused again');
  await vscode.commands.executeCommand('cursorRight');
  await vshell(caller, 'pane new', 'focus-visit-new');
  await assertTextEditorFocused(document, 'pane new after a visit to the panel');
}

async function splitAndNewKeepEditorPaneFocus(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const other = await openEditorPaneBeside();
  await focusPane(other);
  await vshell(caller, 'pane split --direction down', 'focus-pane-split');
  await assertEditorPaneFocused(other, 'pane split next to the caller');
  await vshell(caller, 'pane new', 'focus-pane-new');
  await assertEditorPaneFocused(other, 'pane new next to the caller');
  // A new tab in the group of the focused pane hides that pane, so the focus has to be given back to it.
  const created = await vshell(caller, `pane new --pane ${String(paneIdOf(other))}`, 'focus-pane-new-same-group');
  assert.equal(groupOf(paneWithId(created) ?? caller), groupOf(other), 'the new tab joined the group of the focused pane');
  await assertEditorPaneFocused(other, 'pane new in the group of the focused pane');
}

async function splitAndNewKeepPanelPaneFocus(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const panel = await openPanelPane();
  await focusPane(panel);
  await vshell(caller, 'pane split --direction right', 'focus-panel-split');
  await assertPanelPaneFocused(panel, 'pane split');
  await vshell(caller, 'pane new', 'focus-panel-new');
  await assertPanelPaneFocused(panel, 'pane new in the editor area');
  await vshell(caller, `pane new --pane ${String(paneIdOf(panel))}`, 'focus-panel-new-panel');
  await assertPanelPaneFocused(panel, 'pane new in the panel');
}

async function paneFocusMovesTheFocus(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const panel = await openPanelPane();
  const editorPane = await openEditorPaneBeside();
  const [panelId, editorId] = [paneIdOf(panel), paneIdOf(editorPane)];
  assert.equal(await vshell(caller, `pane focus --pane ${String(panelId)}`, 'focus-panel'), panelId);
  await assertPanelPaneFocused(panel, 'pane focus on a panel pane');
  assert.equal(await vshell(caller, `pane focus --pane ${String(editorId)}`, 'focus-editor'), editorId);
  await assertEditorPaneFocused(editorPane, 'pane focus on an editor pane');
  assert.deepEqual(await vshellError(caller, 'pane focus --pane 999', 'focus-unknown'), { status: '1', error: { code: 'unknown_pane', message: 'there is no pane 999' } });
  assert.deepEqual(await vshellError(caller, 'pane focus', 'focus-usage'), { status: '2', error: { code: 'usage', message: '"pane focus" needs --pane <id>' } });
}

const listRounds = 8;

// A list issued while a pane is being created must not show the new pane before its tab carries its id.
async function listDuringNewShowsIds(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const lists = Array.from({ length: listRounds }, (_, index) => scratchFile(`lag-list-${String(index)}.out`));
  const loop = lists.map((file) => `vshell pane list > '${file}'`).join('; ');
  const { status, stderr } = await runInTerminal(caller, `(vshell pane new > '${scratchFile('lag-new.out')}' & ${loop}; wait)`, 'lag');
  assert.equal(status, '0', stderr);
  const created = (JSON.parse(readFileSync(scratchFile('lag-new.out'), 'utf8')) as { id: number }).id;
  for (const file of lists) {
    const { panes } = JSON.parse(readFileSync(file, 'utf8')) as { panes: ListedPane[] };
    for (const pane of panes) assert.match(pane.label, new RegExp(`^${String(pane.id)}( · |$)`), `${file}: pane ${String(pane.id)} is listed with its id in ${JSON.stringify(panes)}`);
  }
  const { stdout } = await runInTerminal(caller, 'vshell pane list', 'lag-after');
  assert.ok((JSON.parse(stdout) as { panes: ListedPane[] }).panes.some((pane) => pane.id === created), `pane ${String(created)} is listed once new returns`);
}

export const focusScenarios = {
  splitAndNewKeepTextEditorFocus,
  splitKeepsTextEditorInItsOwnGroup,
  newKeepsTextEditorFocusAfterAVisitToThePanel,
  splitAndNewKeepEditorPaneFocus,
  splitAndNewKeepPanelPaneFocus,
  paneFocusMovesTheFocus,
  listDuringNewShowsIds,
};
