import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { hasPaneLabel, nameOf, openTerminal, paneIdOf, pause, runInTerminal, scratchFile, vshellApi, waitFor, type ListedPane } from './support';

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface LayoutNode {
  readonly size?: number;
  readonly groups?: readonly LayoutNode[];
}

const sideBySide = 0;
const wholeEditor: Rect = { left: 0, top: 0, width: 1, height: 1 };

function part(rect: Rect, orientation: number, { start, fraction }: { readonly start: number; readonly fraction: number }): Rect {
  return orientation === sideBySide ? { ...rect, left: rect.left + start * rect.width, width: fraction * rect.width } : { ...rect, top: rect.top + start * rect.height, height: fraction * rect.height };
}

// Leaves of vscode.getEditorLayout, depth first, are the groups in viewColumn order; nested nodes alternate orientation.
function leafRects(node: LayoutNode, orientation: number, rect: Rect): Rect[] {
  if (node.groups === undefined) return [rect];
  const sizes = node.groups.map((child) => child.size ?? 1);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  let start = 0;
  return node.groups.flatMap((child, index) => {
    const size = sizes[index] ?? 1;
    const childRect = part(rect, orientation, { start: start / total, fraction: size / total });
    start += size;
    return leafRects(child, 1 - orientation, childRect);
  });
}

const groupOf = (terminal: vscode.Terminal): vscode.TabGroup | undefined =>
  vscode.window.tabGroups.all.find((group) => group.tabs.some((tab) => tab.input instanceof vscode.TabInputTerminal && tab.label === terminal.name));

const paneWithId = (id: number): vscode.Terminal | undefined => vscode.window.terminals.find((terminal) => paneIdOf(terminal) === id);

async function rectOf(id: number): Promise<Rect> {
  const layout = await vscode.commands.executeCommand<LayoutNode & { orientation: number }>('vscode.getEditorLayout');
  const terminal = paneWithId(id);
  const column = terminal === undefined ? undefined : groupOf(terminal)?.viewColumn;
  const rect = column === undefined ? undefined : leafRects(layout, layout.orientation, wholeEditor)[column - 1];
  assert.ok(rect, `pane ${String(id)} has an editor group`);
  return rect;
}

const tolerance = 0.001;

const sides: Readonly<Record<string, (created: Rect, anchor: Rect) => boolean>> = {
  right: (created, anchor) => created.left >= anchor.left + anchor.width - tolerance,
  left: (created, anchor) => created.left + created.width <= anchor.left + tolerance,
  down: (created, anchor) => created.top >= anchor.top + anchor.height - tolerance,
  up: (created, anchor) => created.top + created.height <= anchor.top + tolerance,
};

async function assertSide(created: number, direction: string, anchor: number): Promise<void> {
  const [createdRect, anchorRect] = [await rectOf(created), await rectOf(anchor)];
  assert.ok(sides[direction]?.(createdRect, anchorRect), `pane ${String(created)} is ${direction} of pane ${String(anchor)}: ${JSON.stringify({ createdRect, anchorRect })}`);
}

const activeTabLabel = (): string | undefined => vscode.window.tabGroups.activeTabGroup.activeTab?.label;

async function resetEditorArea(): Promise<void> {
  vscode.window.terminals.forEach((terminal) => {
    terminal.dispose();
  });
  await waitFor(() => vscode.window.terminals.length === 0, 'all terminals closed');
  await vscode.commands.executeCommand('workbench.action.closeAllGroups');
  // The group left behind keeps the lock of an earlier split, and a locked group would push the next terminal into a new group.
  await vscode.commands.executeCommand('workbench.action.unlockEditorGroup');
  await waitFor(() => vscode.window.tabGroups.all.length === 1, `a single editor group, seen ${String(vscode.window.tabGroups.all.length)}`);
}

async function openCaller(): Promise<vscode.Terminal> {
  const api = await vshellApi();
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location: { viewColumn: vscode.ViewColumn.Active } });
  await waitFor(() => hasPaneLabel(caller) && activeTabLabel() === caller.name, 'the caller labelled and focused');
  assert.deepEqual(vscode.window.tabGroups.all.map((group) => group.tabs.length), [1], 'the caller is alone in the editor area');
  return caller;
}

async function vshell(caller: vscode.Terminal, args: string, outputName: string): Promise<number> {
  const { stdout, stderr, status } = await runInTerminal(caller, `vshell ${args}`, outputName);
  assert.equal(status, '0', `vshell ${args} failed: ${stderr}`);
  const { id } = JSON.parse(stdout) as { id: number };
  assert.ok(paneWithId(id), `pane ${String(id)} exists`);
  return id;
}

async function vshellError(caller: vscode.Terminal, args: string, outputName: string): Promise<{ status: string; error: { code: string; message: string } }> {
  const { stdout, stderr, status } = await runInTerminal(caller, `vshell ${args}`, outputName);
  assert.equal(stdout, '', `vshell ${args} printed nothing on stdout`);
  return { status, ...(JSON.parse(stderr) as { error: { code: string; message: string } }) };
}

const assertCallerFocused = (caller: vscode.Terminal, after: string): void => {
  assert.equal(activeTabLabel(), caller.name, `focus is back on the caller after ${after}`);
};

async function splitsInFourDirections(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const center = await vshell(caller, 'pane split --direction right', 'split-center');
  await assertSide(center, 'right', paneIdOf(caller));
  assertCallerFocused(caller, 'the first split');
  for (const direction of ['up', 'down', 'left', 'right']) {
    const created = await vshell(caller, `pane split --direction ${direction} --pane ${String(center)}`, `split-${direction}`);
    await assertSide(created, direction, center);
    assertCallerFocused(caller, `split ${direction}`);
  }
  assert.equal(vscode.window.terminals.length, 6);
}

async function splitRunsCommandInAnchorDirectory(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const directory = scratchFile('anchor directory');
  mkdirSync(directory);
  caller.sendText(`cd '${directory}'`);
  const output = scratchFile('split-command.txt');
  const created = await vshell(caller, `pane split --direction down --command "pwd > '${output}'"`, 'split-command');
  await waitFor(() => existsSync(output) && readFileSync(output, 'utf8').endsWith('\n'), 'the command to run in the new pane');
  assert.equal(readFileSync(output, 'utf8').trim(), directory);
  await assertSide(created, 'down', paneIdOf(caller));
}

async function concurrentSplitsBothLand(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const left = await vshell(caller, 'pane split --direction right', 'concurrent-anchor-left');
  const right = await vshell(caller, `pane split --direction right --pane ${String(left)}`, 'concurrent-anchor-right');
  const [first, second] = [scratchFile('concurrent-1.out'), scratchFile('concurrent-2.out')];
  const both = `vshell pane split --direction down --pane ${String(left)} > '${first}' & vshell pane split --direction down --pane ${String(right)} > '${second}'; wait`;
  const { status } = await runInTerminal(caller, `(${both})`, 'concurrent');
  assert.equal(status, '0');
  const ids = [first, second].map((file) => (JSON.parse(readFileSync(file, 'utf8')) as { id: number }).id);
  await assertSide(ids[0] ?? 0, 'down', left);
  await assertSide(ids[1] ?? 0, 'down', right);
  assertCallerFocused(caller, 'two concurrent splits');
}

async function splitRefusesBadAnchors(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const api = await vshellApi();
  const panel = await openTerminal({ ...api.relayTerminalOptions(), location: vscode.TerminalLocation.Panel });
  await waitFor(() => hasPaneLabel(panel), 'the panel pane labelled');
  const panelId = paneIdOf(panel);
  const tabsPerGroup = (): number[] => vscode.window.tabGroups.all.map((group) => group.tabs.length);
  const groupsBefore = tabsPerGroup();
  assert.deepEqual(await vshellError(caller, `pane split --direction up --pane ${String(panelId)}`, 'split-panel'), {
    status: '1',
    error: { code: 'anchor_in_panel', message: `pane ${String(panelId)} is in the terminal panel; split needs a pane in the editor area` },
  });
  assert.deepEqual(await vshellError(caller, 'pane split --direction up --pane 999', 'split-unknown'), {
    status: '1',
    error: { code: 'unknown_pane', message: 'there is no pane 999' },
  });
  assert.deepEqual(await vshellError(caller, 'pane split', 'split-usage'), {
    status: '2',
    error: { code: 'usage', message: '"pane split" needs --direction left|right|up|down' },
  });
  assert.deepEqual(
    tabsPerGroup(),
    groupsBefore,
    'refused splits leave the editor groups as they were',
  );
}

// A probe opened at ViewColumn.Active from a locked group lands in another group, so it tells whether the lock held.
async function groupIsLocked(terminal: vscode.Terminal): Promise<boolean> {
  const group = groupOf(terminal);
  terminal.show(false);
  await waitFor(() => activeTabLabel() === terminal.name, `focus on ${nameOf(terminal)}`);
  const probe = await openTerminal({ shellPath: '/bin/sh', name: 'lock probe', location: { viewColumn: vscode.ViewColumn.Active } });
  await waitFor(() => groupOf(probe) !== undefined, 'the probe tab');
  const locked = groupOf(probe) !== group;
  probe.dispose();
  return locked;
}

async function newTabJoinsAnchorGroup(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const side = await vshell(caller, 'pane split --direction right', 'new-side');
  const sideTerminal = paneWithId(side);
  assert.ok(sideTerminal);
  const groups = vscode.window.tabGroups.all.length;
  const directory = scratchFile('side directory');
  mkdirSync(directory);
  sideTerminal.sendText(`cd '${directory}'`);
  const output = scratchFile('new-command.txt');
  const created = await vshell(caller, `pane new --pane ${String(side)} --command "pwd > '${output}'"`, 'new-in-side');
  await waitFor(() => existsSync(output) && readFileSync(output, 'utf8').endsWith('\n'), 'the command to run in the new tab');
  assert.equal(readFileSync(output, 'utf8').trim(), directory, 'the new tab starts in the directory of its anchor');
  const createdTerminal = paneWithId(created);
  assert.ok(createdTerminal);
  assert.equal(vscode.window.tabGroups.all.length, groups, 'no group was added');
  assert.equal(groupOf(createdTerminal)?.viewColumn, groupOf(sideTerminal)?.viewColumn, 'the tab joined the group of its anchor');
  assertCallerFocused(caller, 'pane new');
  const own = await vshell(caller, 'pane new', 'new-in-own');
  assert.equal(groupOf(paneWithId(own) ?? caller)?.viewColumn, groupOf(caller)?.viewColumn, 'pane new without --pane joins the caller group');
  assert.ok(await groupIsLocked(sideTerminal), 'the anchor group is still locked');
}

async function newTabNextToPanelPaneOpensInPanel(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const api = await vshellApi();
  const panel = await openTerminal({ ...api.relayTerminalOptions(), location: vscode.TerminalLocation.Panel });
  await waitFor(() => hasPaneLabel(panel), 'the panel pane labelled');
  const created = await vshell(caller, `pane new --pane ${String(paneIdOf(panel))}`, 'new-panel');
  const createdTerminal = paneWithId(created);
  assert.ok(createdTerminal);
  assert.equal(groupOf(createdTerminal), undefined, 'the new pane has no editor tab');
  assertCallerFocused(caller, 'pane new in the panel');
}

async function failedSplitLeavesLayoutAsItWas(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const api = await vshellApi();
  const launcher = String(api.relayTerminalOptions().shellArgs?.[0]);
  const original = readFileSync(launcher, 'utf8');
  const layoutBefore = vscode.window.tabGroups.all.map((group) => group.tabs.length);
  writeFileSync(launcher, 'setInterval(() => undefined, 1000);\n');
  try {
    const { status, error } = await vshellError(caller, 'pane split --direction right', 'split-timeout');
    assert.equal(status, '1');
    assert.equal(error.code, 'timeout', error.message);
  } finally {
    writeFileSync(launcher, original);
  }
  await waitFor(() => vscode.window.terminals.length === 1, 'the pane that never attached to close');
  assert.deepEqual(vscode.window.tabGroups.all.map((group) => group.tabs.length), layoutBefore, 'the empty group of the failed split was closed');
  assertCallerFocused(caller, 'a failed split');
}

const focusHoldCheckMs = 800;
// vsc-shell numbers a terminal of another profile once the relay attach grace (2 s) has passed.
const hostAttachGraceMs = 2500;

async function panelCallerKeepsFocus(): Promise<void> {
  await resetEditorArea();
  const api = await vshellApi();
  const anchor = await openTerminal({ ...api.relayTerminalOptions(), location: { viewColumn: vscode.ViewColumn.Active } });
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location: vscode.TerminalLocation.Panel });
  caller.show(false);
  await waitFor(() => hasPaneLabel(anchor) && hasPaneLabel(caller) && vscode.window.activeTerminal === caller, 'both panes labelled and the panel caller focused');
  await vshell(caller, `pane split --direction right --pane ${String(paneIdOf(anchor))}`, 'panel-caller-split');
  await vshell(caller, `pane new --pane ${String(paneIdOf(anchor))}`, 'panel-caller-new');
  await pause(focusHoldCheckMs);
  assert.equal(vscode.window.activeTerminal, caller, `the panel caller keeps the focus, active is "${String(vscode.window.activeTerminal?.name)}"`);
}

// The extension host runs no terminal, so a vshell it starts has no terminal among its ancestors.
async function callerOutsideTheWindowIsRefused(): Promise<void> {
  const api = await vshellApi();
  const extension = vscode.extensions.getExtension('n4ndp.vsc-shell');
  assert.ok(extension);
  const cli = spawn(process.execPath, [join(extension.extensionPath, 'out', 'src', 'cli', 'vshell.js'), 'pane', 'new'], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VSHELL_SOCKET: api.socketPath },
  });
  let stdout = '';
  let stderr = '';
  cli.stdout.setEncoding('utf8').on('data', (data: string) => (stdout += data));
  cli.stderr.setEncoding('utf8').on('data', (data: string) => (stderr += data));
  const exitCode = await new Promise<number | null>((resolve) => cli.once('exit', resolve));
  assert.equal(exitCode, 1);
  assert.equal(stdout, '');
  assert.deepEqual(JSON.parse(stderr), { error: { code: 'unknown_caller', message: 'vshell is not running in a terminal of this VS Code window' } });
}

async function anchorWithSharedLabelIsRefused(): Promise<void> {
  await resetEditorArea();
  const caller = await openCaller();
  const twins = [1, 2].map(() => vscode.window.createTerminal({ shellPath: '/bin/sh', location: { viewColumn: vscode.ViewColumn.Active, preserveFocus: true } }));
  // Two tabs renamed alike by hand, after vsc-shell has numbered them, share one label.
  await pause(hostAttachGraceMs);
  for (const twin of twins) {
    twin.show(false);
    await waitFor(() => activeTabLabel() === twin.name, `focus on ${nameOf(twin)}`);
    await vscode.commands.executeCommand('workbench.action.terminal.renameWithArg', { name: 'twin' });
    await waitFor(() => twin.name === 'twin', 'the manual rename');
  }
  caller.show(false);
  await waitFor(() => activeTabLabel() === caller.name, 'focus back on the caller');
  const { stdout } = await runInTerminal(caller, 'vshell pane list', 'twins-list');
  const twin = (JSON.parse(stdout) as { panes: ListedPane[] }).panes.find((pane) => pane.label === 'twin');
  assert.ok(twin, `a pane labelled "twin" in ${stdout}`);
  assert.equal(twin.location, 'unknown');
  const layoutBefore = vscode.window.tabGroups.all.map((group) => group.tabs.length);
  assert.deepEqual(await vshellError(caller, `pane split --direction down --pane ${String(twin.id)}`, 'split-twin'), {
    status: '1',
    error: { code: 'anchor_not_found', message: `pane ${String(twin.id)} cannot be found among the tabs: another tab is also labelled "twin"` },
  });
  assert.deepEqual(vscode.window.tabGroups.all.map((group) => group.tabs.length), layoutBefore);
  twins.forEach((terminal) => {
    terminal.dispose();
  });
}

export const splitScenarios = {
  failedSplitLeavesLayoutAsItWas,
  panelCallerKeepsFocus,
  callerOutsideTheWindowIsRefused,
  anchorWithSharedLabelIsRefused,
  splitsInFourDirections,
  splitRunsCommandInAnchorDirectory,
  concurrentSplitsBothLand,
  splitRefusesBadAnchors,
  newTabJoinsAnchorGroup,
  newTabNextToPanelPaneOpensInPanel,
};
