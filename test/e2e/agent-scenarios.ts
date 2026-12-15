import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { agentDirectory, agentStartMs, agentTurnMs, agyCommand, claudeCommand, launch, openCaller, pongPrompt, quote, screenLines, startAgent, untrustedDirectory, vshellIn, waitArgs, type AgentStatus, type Vshell } from './agent-support';
import { hasPaneLabel, openTerminal, paneIdOf, scratchFile, timeoutMs, vshellApi, waitFor } from './support';

// The prompt line quotes the word as well, so only a line holding the word alone is the answer.
const answeredPong = (lines: readonly string[]): boolean => lines.some((line) => /^\W*PONG\W*$/.test(line.trim()));

async function claudeAnswersAndBlocksOnPermission(): Promise<void> {
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const claude = await startAgent(cli, launch(agentDirectory(), claudeCommand), 'claude');
  const ready = await cli.ok<AgentStatus>(waitArgs(claude, 'idle', agentStartMs), 'claude-ready', agentStartMs);
  assert.deepEqual({ agent: ready.agent, state: ready.state }, { agent: 'claude', state: 'idle' }, JSON.stringify(ready));
  assert.equal((await cli.ok<AgentStatus>(`pane state --pane ${String(claude)}`, 'claude-state')).state, 'idle');
  const answered = await cli.ok<AgentStatus>(`pane prompt --pane ${String(claude)} --wait --timeout ${String(agentTurnMs)} --text ${quote(pongPrompt)}`, 'claude-pong', agentTurnMs);
  assert.equal(answered.state, 'idle', JSON.stringify(answered));
  const answer = await screenLines(cli, claude, 'claude-pong-read');
  assert.ok(answeredPong(answer), `PONG on its own line in ${JSON.stringify(answer)}`);
  const counting = `pane prompt --pane ${String(claude)} --wait --until working --timeout 30000 --text ${quote('Count from 1 to 60, one number per line. Do not use any tools.')}`;
  assert.equal((await cli.ok<AgentStatus>(counting, 'claude-count', 30000)).state, 'working');
  assert.deepEqual(await cli.fails(`pane prompt --pane ${String(claude)} --text ignored`, 'claude-busy'), { status: '1', code: 'agent_busy' });
  await cli.ok<AgentStatus>(waitArgs(claude, 'idle', agentTurnMs), 'claude-count-done', agentTurnMs);
  const probe = scratchFile('claude-permission-probe');
  const touch = `pane prompt --pane ${String(claude)} --wait --timeout ${String(agentTurnMs)} --text ${quote(`Use the Bash tool to run exactly this command: touch ${probe}`)}`;
  const dialog = await cli.ok<AgentStatus>(touch, 'claude-permission', agentTurnMs);
  assert.equal(dialog.state, 'blocked', JSON.stringify(dialog));
  assert.deepEqual(await cli.fails(`pane prompt --pane ${String(claude)} --text yes`, 'claude-blocked'), { status: '1', code: 'agent_blocked' });
  await cli.ok(`pane send-keys --pane ${String(claude)} --keys esc`, 'claude-decline');
  assert.equal((await cli.ok<AgentStatus>(waitArgs(claude, 'idle', agentTurnMs), 'claude-declined', agentTurnMs)).state, 'idle');
  assert.equal(existsSync(probe), false, 'the declined command did not run');
}

async function claudeFolderTrustBlocksUntilAnswered(): Promise<void> {
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const claude = await startAgent(cli, launch(untrustedDirectory('claude-untrusted'), claudeCommand), 'claude-trust');
  const trust = await cli.ok<AgentStatus>(waitArgs(claude, 'blocked', agentStartMs), 'claude-trust-wait', agentStartMs);
  assert.deepEqual({ agent: trust.agent, state: trust.state }, { agent: 'claude', state: 'blocked' }, JSON.stringify(trust));
  assert.deepEqual(await cli.fails(`pane prompt --pane ${String(claude)} --text yes`, 'claude-trust-prompt'), { status: '1', code: 'agent_blocked' });
  await cli.ok(`pane send-keys --pane ${String(claude)} --keys esc`, 'claude-trust-cancel');
  assert.deepEqual(await cli.fails(waitArgs(claude, 'idle', 30000), 'claude-trust-exit', 30000), { status: '1', code: 'agent_exited' });
}

async function agyFolderTrustBlocksInThePanel(): Promise<void> {
  const caller = await openCaller(vscode.TerminalLocation.Panel);
  const cli = vshellIn(caller);
  const agy = await startAgent(cli, launch(untrustedDirectory('agy-untrusted'), agyCommand), 'agy-trust');
  const trust = await cli.ok<AgentStatus>(waitArgs(agy, 'blocked', agentStartMs), 'agy-trust-wait', agentStartMs);
  assert.equal(trust.agent, 'agy', JSON.stringify(trust));
  assert.match(trust.rule, /^trust_prompt/);
  assert.deepEqual(await cli.fails(`pane prompt --pane ${String(agy)} --text yes`, 'agy-trust-prompt'), { status: '1', code: 'agent_blocked' });
  await cli.ok(`pane send-keys --pane ${String(agy)} --keys "ctrl+c ctrl+c"`, 'agy-quit');
  assert.deepEqual(await cli.fails(waitArgs(agy, 'idle', 30000), 'agy-trust-exit', 30000), { status: '1', code: 'agent_exited' });
}

// The fixed test directory is trusted once for agy by answering its dialog; it holds nothing but the agent's work.
async function agyAnswersAPrompt(): Promise<void> {
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const agy = await startAgent(cli, launch(agentDirectory(), agyCommand), 'agy');
  const first = await cli.ok<AgentStatus>(waitArgs(agy, 'idle,blocked', agentStartMs), 'agy-ready', agentStartMs);
  if (first.state === 'blocked' && first.rule.startsWith('trust_prompt')) {
    await cli.ok(`pane send-keys --pane ${String(agy)} --keys enter`, 'agy-trust-accept');
    await cli.ok<AgentStatus>(waitArgs(agy, 'idle', agentStartMs), 'agy-trusted', agentStartMs);
  }
  const answered = await cli.ok<AgentStatus>(`pane prompt --pane ${String(agy)} --wait --timeout ${String(agentTurnMs)} --text ${quote(pongPrompt)}`, 'agy-pong', agentTurnMs);
  assert.deepEqual({ agent: answered.agent, state: answered.state }, { agent: 'agy', state: 'idle' }, JSON.stringify(answered));
  const answer = await screenLines(cli, agy, 'agy-pong-read');
  assert.ok(answeredPong(answer), `PONG on its own line in ${JSON.stringify(answer)}`);
}

const pingPrompt = 'Reply with exactly the word PING and nothing else. Do not use any tools.';
const answeredPing = (lines: readonly string[]): boolean => lines.some((line) => /^\W*PING\W*$/.test(line.trim()));

// agy draws inline on the normal screen and opens panels such as /help on the alternate screen; after one, its turns must
// still end in idle.
async function agyStateFollowsItsInlineScreen(): Promise<void> {
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const agy = await startAgent(cli, launch(agentDirectory(), agyCommand), 'agy-inline');
  assert.equal((await cli.ok<AgentStatus>(waitArgs(agy, 'idle', agentStartMs), 'agy-inline-ready', agentStartMs)).state, 'idle');
  await cli.ok(`pane send-text --pane ${String(agy)} --text /help`, 'agy-help-type');
  await cli.ok(`pane send-keys --pane ${String(agy)} --keys enter`, 'agy-help-open');
  await waitForScreen(cli, agy, { shows: (text) => text.includes('Quick Reference'), outputName: 'agy-help-shown' });
  await cli.ok(`pane send-keys --pane ${String(agy)} --keys esc`, 'agy-help-close');
  assert.equal((await cli.ok<AgentStatus>(waitArgs(agy, 'idle', agentStartMs), 'agy-help-closed', agentStartMs)).state, 'idle');
  const pong = await cli.ok<AgentStatus>(`pane prompt --pane ${String(agy)} --wait --timeout ${String(agentTurnMs)} --text ${quote(pongPrompt)}`, 'agy-inline-pong', agentTurnMs);
  assert.deepEqual({ agent: pong.agent, state: pong.state }, { agent: 'agy', state: 'idle' }, JSON.stringify(pong));
  assert.ok(answeredPong(await screenLines(cli, agy, 'agy-inline-pong-read')), 'PONG on its own line');
  const ping = await cli.ok<AgentStatus>(`pane prompt --pane ${String(agy)} --wait --timeout ${String(agentTurnMs)} --text ${quote(pingPrompt)}`, 'agy-inline-ping', agentTurnMs);
  assert.deepEqual({ agent: ping.agent, state: ping.state }, { agent: 'agy', state: 'idle' }, JSON.stringify(ping));
  assert.ok(answeredPing(await screenLines(cli, agy, 'agy-inline-ping-read')), 'PING on its own line');
  assert.equal((await cli.ok<AgentStatus>(`pane state --pane ${String(agy)}`, 'agy-inline-state')).state, 'idle');
}

interface ExpectedScreen {
  readonly shows: (text: string) => boolean;
  readonly outputName: string;
}

async function waitForScreen(cli: Vshell, id: number, { shows, outputName }: ExpectedScreen): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 1; Date.now() < deadline; attempt += 1) {
    const { text } = await cli.ok<{ text: string }>(`pane read --pane ${String(id)} --source visible`, `${outputName}-${String(attempt)}`);
    if (shows(text)) return;
  }
  assert.fail(`pane ${String(id)} never showed the expected screen`);
}

async function agentCommandsReportErrors(): Promise<void> {
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const own = await cli.ok<AgentStatus>('pane state', 'own-state');
  assert.deepEqual(own, { id: paneIdOf(caller), agent: null, state: 'unknown', rule: 'no_agent' });
  assert.deepEqual(await cli.fails('pane wait --timeout 300', 'own-wait'), { status: '1', code: 'timeout' });
  assert.deepEqual(await cli.fails('pane prompt --text hi', 'own-prompt'), { status: '1', code: 'agent_not_ready' });
  assert.deepEqual(await cli.fails('pane state --pane 999', 'state-unknown-pane'), { status: '1', code: 'unknown_pane' });
  assert.deepEqual(await cli.fails('pane wait --until done', 'wait-usage'), { status: '2', code: 'usage' });
  assert.deepEqual(await cli.fails('pane prompt --text hi --timeout 5', 'prompt-usage'), { status: '2', code: 'usage' });
  const plain = await openTerminal({ shellPath: '/bin/sh', location: vscode.TerminalLocation.Panel });
  plain.show(false);
  await waitFor(() => /^\d+$/.test(plain.name), 'the plain terminal id');
  const plainId = paneIdOf(plain);
  assert.deepEqual(await cli.fails(`pane state --pane ${String(plainId)}`, 'plain-state'), { status: '1', code: 'uncaptured' });
  assert.deepEqual(await cli.fails(`pane wait --pane ${String(plainId)}`, 'plain-wait'), { status: '1', code: 'uncaptured' });
}

interface AgentReloadState {
  readonly callerId: number;
  readonly claudeId: number;
}

const agentReloadStatePath = (): string => scratchFile('agent-reload-state.json');

// Runs after the other panes are prepared for the reload and keeps them open.
async function prepareAgentReload(): Promise<void> {
  const api = await vshellApi();
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location: { viewColumn: vscode.ViewColumn.Active } });
  await waitFor(() => hasPaneLabel(caller), 'the agent caller labelled');
  const cli = vshellIn(caller);
  const claude = await startAgent(cli, launch(agentDirectory(), claudeCommand), 'reload-claude');
  await cli.ok<AgentStatus>(waitArgs(claude, 'idle', agentStartMs), 'reload-claude-ready', agentStartMs);
  const state: AgentReloadState = { callerId: paneIdOf(caller), claudeId: claude };
  writeFileSync(agentReloadStatePath(), JSON.stringify(state));
}

// A reloaded window has no OSC title of the agent, as Herdr after a handoff; the screen rules still read its state.
async function agentIsRecognizedAfterReload(): Promise<void> {
  const { callerId, claudeId } = JSON.parse(readFileSync(agentReloadStatePath(), 'utf8')) as AgentReloadState;
  await vshellApi();
  await waitFor(() => vscode.window.terminals.some((terminal) => paneIdOf(terminal) === callerId), 'the agent caller after the reload');
  const caller = vscode.window.terminals.find((terminal) => paneIdOf(terminal) === callerId);
  assert.ok(caller);
  const cli = vshellIn(caller);
  const after = await cli.ok<AgentStatus>(waitArgs(claudeId, 'idle', agentStartMs), 'reload-claude-after', agentStartMs);
  assert.deepEqual({ agent: after.agent, state: after.state }, { agent: 'claude', state: 'idle' }, JSON.stringify(after));
  await cli.ok(`pane send-keys --pane ${String(claudeId)} --keys "ctrl+c ctrl+c"`, 'reload-claude-quit');
}

export const agentScenarios = {
  agentCommandsReportErrors,
  claudeAnswersAndBlocksOnPermission,
  claudeFolderTrustBlocksUntilAnswered,
  agyFolderTrustBlocksInThePanel,
  agyAnswersAPrompt,
  agyStateFollowsItsInlineScreen,
};

export const agentReloadPreparation = { prepareAgentReload };

export const agentAfterReloadScenarios = { agentIsRecognizedAfterReload };
