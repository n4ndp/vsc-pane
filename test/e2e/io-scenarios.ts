import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { closeAllTerminals, hasPaneLabel, nameOf, openTerminal, paneIdOf, pause, runInTerminal, scratchFile, timeoutMs, vshellApi, vshellError, waitFor } from './support';

const editor = { viewColumn: vscode.ViewColumn.Active };
// Typed text that wrongly ran as a command would have created its marker by then.
const notRunSettleMs = 1000;

interface ReadReply {
  readonly id: number;
  readonly text: string;
}

async function openRelayPanes(count: number): Promise<vscode.Terminal[]> {
  await closeAllTerminals();
  const api = await vshellApi();
  const terminals: vscode.Terminal[] = [];
  for (let index = 0; index < count; index += 1) terminals.push(await openTerminal({ ...api.relayTerminalOptions(), location: editor }));
  await waitFor(() => terminals.every(hasPaneLabel), 'every relay pane labelled');
  return terminals;
}

// The marker file is written after the command, so its output is on the screen once the file exists.
async function runAndWait(terminal: vscode.Terminal, command: string, markerName: string): Promise<void> {
  const marker = scratchFile(markerName);
  terminal.sendText(`${command}; touch '${marker}'`);
  await waitFor(() => existsSync(marker), `"${command}" to finish`);
}

async function readPane(caller: vscode.Terminal, args: string, outputName: string): Promise<ReadReply> {
  const { stdout, stderr, status } = await runInTerminal(caller, `vshell pane read ${args}`, outputName);
  assert.equal(status, '0', `pane read ${args} failed: ${stderr}`);
  return JSON.parse(stdout) as ReadReply;
}

async function runOk(caller: vscode.Terminal, command: string, outputName: string): Promise<unknown> {
  const { stdout, stderr, status } = await runInTerminal(caller, command, outputName);
  assert.equal(status, '0', `${command} failed: ${stderr}`);
  return JSON.parse(stdout) as unknown;
}

// The screen follows the pane a moment after its program writes, so the read is repeated until it shows the lines.
interface Reader {
  readonly caller: vscode.Terminal;
  readonly id: number;
}

async function readUntil({ caller, id }: Reader, wanted: (lines: readonly string[]) => boolean, outputName: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt += 1) {
    const { text } = await readPane(caller, `--pane ${String(id)}`, `${outputName}-${String(attempt)}`);
    if (wanted(text.split('\n'))) return;
    assert.ok(Date.now() < deadline, `${outputName}: the expected lines never showed in ${JSON.stringify(text)}`);
  }
}

async function readReturnsRecentAndVisibleLines(): Promise<void> {
  const [caller, target] = await openRelayPanes(2);
  assert.ok(caller && target);
  await runAndWait(target, 'seq 1 30', 'seq-done');
  const id = paneIdOf(target);
  const lastFive = await readPane(caller, `--pane ${String(id)} --lines 5`, 'read-five');
  assert.equal(lastFive.id, id);
  assert.equal(lastFive.text.split('\n').length, 5, `five lines in ${JSON.stringify(lastFive.text)}`);
  assert.ok(lastFive.text.split('\n').includes('30') && !lastFive.text.split('\n').includes('25'), `the last lines in ${JSON.stringify(lastFive.text)}`);
  const recent = await readPane(caller, `--pane ${String(id)}`, 'read-default');
  assert.ok(['1', '15', '30'].every((line) => recent.text.split('\n').includes(line)), `the whole sequence in ${JSON.stringify(recent.text)}`);
  const visible = await readPane(caller, `--pane ${String(id)} --source visible`, 'read-visible');
  const everything = await readPane(caller, `--pane ${String(id)} --lines 1000`, 'read-everything');
  assert.ok(visible.text.split('\n').includes('30'), `the screen shows the end of the sequence: ${JSON.stringify(visible.text)}`);
  assert.ok(everything.text.endsWith(visible.text), `the visible rows ${JSON.stringify(visible.text)} end the recent lines ${JSON.stringify(everything.text)}`);
}

async function readDefaultsToTheCallingPane(): Promise<void> {
  const [caller] = await openRelayPanes(1);
  assert.ok(caller);
  await runAndWait(caller, 'echo own-pane-marker', 'own-marker-done');
  const own = await readPane(caller, '--lines 20', 'read-own');
  assert.equal(own.id, paneIdOf(caller));
  assert.ok(own.text.split('\n').includes('own-pane-marker'), `the caller's own output in ${JSON.stringify(own.text)}`);
}

async function readRefusesPanesWithoutAScreen(): Promise<void> {
  const [caller] = await openRelayPanes(1);
  assert.ok(caller);
  const other = await openTerminal({ shellPath: '/bin/sh', location: vscode.TerminalLocation.Panel });
  other.show(false);
  await waitFor(() => /^\d+$/.test(nameOf(other)), 'the panel terminal id');
  const otherId = paneIdOf(other);
  assert.deepEqual(await vshellError(caller, `pane read --pane ${String(otherId)}`, 'read-uncaptured'), {
    status: '1',
    error: { code: 'uncaptured', message: `pane ${String(otherId)} has no captured screen; only panes started with the vsc-shell profile have one` },
  });
  assert.deepEqual(await vshellError(caller, 'pane read --pane 999', 'read-unknown'), { status: '1', error: { code: 'unknown_pane', message: 'there is no pane 999' } });
  assert.deepEqual(await vshellError(caller, 'pane read --source visible --lines 3', 'read-usage'), { status: '2', error: { code: 'usage', message: '--lines applies to --source recent only' } });
}

async function sendTextTypesWithoutPressingEnter(): Promise<void> {
  const [caller, target] = await openRelayPanes(2);
  assert.ok(caller && target);
  const id = paneIdOf(target);
  const marker = scratchFile('typed-text.marker');
  assert.deepEqual(await runOk(caller, `vshell pane send-text --pane ${String(id)} --text "touch '${marker}'"`, 'send-text'), { id });
  await readUntil({ caller, id }, (lines) => lines.some((line) => line.endsWith(`touch '${marker}'`)), 'typed-text-shown');
  await pause(notRunSettleMs);
  assert.equal(existsSync(marker), false, 'the typed command waits for enter');
  assert.deepEqual(await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys enter`, 'send-enter'), { id });
  await waitFor(() => existsSync(marker), 'the typed command to run after enter');
}

async function sendTextReadsStandardInput(): Promise<void> {
  const [caller, target] = await openRelayPanes(2);
  assert.ok(caller && target);
  const id = paneIdOf(target);
  const marker = scratchFile('stdin-text.marker');
  await runOk(caller, `printf '%s\\n' "touch ${marker}" | vshell pane send-text --pane ${String(id)} --text -`, 'send-stdin');
  await readUntil({ caller, id }, (lines) => lines.some((line) => line.endsWith(`touch ${marker}`)), 'stdin-text-shown');
  await pause(notRunSettleMs);
  assert.equal(existsSync(marker), false, 'the final newline of standard input is not typed as enter');
  await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys enter`, 'stdin-enter');
  await waitFor(() => existsSync(marker), 'the command from standard input to run after enter');
}

// cat -v prints the bytes it receives, so the arrow shows as ^[OA in application cursor mode and ^[[A otherwise.
async function sendKeysFollowsCursorMode(): Promise<void> {
  const [caller, target] = await openRelayPanes(2);
  assert.ok(caller && target);
  const id = paneIdOf(target);
  target.sendText(String.raw`printf '\033[?1h'; echo application-mode; cat -v`);
  await readUntil({ caller, id }, (lines) => lines.includes('application-mode'), 'application-ready');
  await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys "up enter"`, 'keys-application');
  await readUntil({ caller, id }, (lines) => lines.includes('^[OA'), 'application-arrow');
  await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys ctrl+c`, 'keys-interrupt');
  target.sendText(String.raw`printf '\033[?1l'; echo normal-mode; cat -v`);
  await readUntil({ caller, id }, (lines) => lines.includes('normal-mode'), 'normal-ready');
  await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys "up enter"`, 'keys-normal');
  await readUntil({ caller, id }, (lines) => lines.includes('^[[A'), 'normal-arrow');
  await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys ctrl+c`, 'keys-interrupt-normal');
}

async function inputReachesPanesWithoutAScreen(): Promise<void> {
  const [caller] = await openRelayPanes(1);
  assert.ok(caller);
  const other = await openTerminal({ shellPath: '/bin/sh', location: vscode.TerminalLocation.Panel });
  other.show(false);
  await waitFor(() => /^\d+$/.test(nameOf(other)), 'the panel terminal id');
  const otherId = paneIdOf(other);
  const marker = scratchFile('plain-terminal.marker');
  await runOk(caller, `vshell pane send-text --pane ${String(otherId)} --text "touch '${marker}'"`, 'plain-text');
  await runOk(caller, `vshell pane send-keys --pane ${String(otherId)} --keys enter`, 'plain-enter');
  await waitFor(() => existsSync(marker), 'the command typed into the plain terminal to run');
  const unknownKey = await vshellError(caller, 'pane send-keys --keys "up f13"', 'keys-unknown');
  assert.equal(unknownKey.status, '2');
  assert.match(unknownKey.error.message, /^unknown key "f13"; known keys: enter, /);
  assert.deepEqual(await vshellError(caller, 'pane send-text', 'text-missing'), { status: '2', error: { code: 'usage', message: '"pane send-text" needs --text <text>' } });
  const unknownPane = { status: '1', error: { code: 'unknown_pane', message: 'there is no pane 999' } };
  assert.deepEqual(await vshellError(caller, 'pane send-text --pane 999 --text x', 'text-unknown-pane'), unknownPane);
  assert.deepEqual(await vshellError(caller, 'pane send-keys --pane 999 --keys enter', 'keys-unknown-pane'), unknownPane);
}

async function readAndSendReachPanelPanes(): Promise<void> {
  const [caller] = await openRelayPanes(1);
  assert.ok(caller);
  const api = await vshellApi();
  const panel = await openTerminal({ ...api.relayTerminalOptions(), location: vscode.TerminalLocation.Panel });
  await waitFor(() => hasPaneLabel(panel), 'the panel pane labelled');
  const id = paneIdOf(panel);
  await runOk(caller, `vshell pane send-text --pane ${String(id)} --text "echo panel-marker"`, 'panel-text');
  await runOk(caller, `vshell pane send-keys --pane ${String(id)} --keys enter`, 'panel-enter');
  await readUntil({ caller, id }, (lines) => lines.includes('panel-marker'), 'panel-output');
}

export const ioScenarios = {
  readReturnsRecentAndVisibleLines,
  readDefaultsToTheCallingPane,
  readRefusesPanesWithoutAScreen,
  sendTextTypesWithoutPressingEnter,
  sendTextReadsStandardInput,
  sendKeysFollowsCursorMode,
  inputReachesPanesWithoutAScreen,
  readAndSendReachPanelPanes,
};
