import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { closeAllTerminals, hasPaneLabel, openTerminal, runInTerminalWithin, scratchFile, timeoutMs, vshellApi, waitFor, type CommandOutput } from './support';

// A real agent takes seconds to start, plus the 3 s in which its state is not read yet; a short turn takes seconds.
export const agentStartMs = 90000;
export const agentTurnMs = 180000;
export const cliSlackMs = 15000;

// The agents run without the user's settings, hooks, plugins and MCP servers, so test prompts reach none of them.
export const claudeCommand = 'claude --model sonnet --effort medium --permission-mode default --setting-sources project,local --strict-mcp-config';
export const agyCommand = 'agy --model gemini-4-hydrogen-medium';
export const pongPrompt = 'Reply with exactly the word PONG and nothing else. Do not use any tools.';

export interface AgentStatus {
  readonly id: number;
  readonly agent: string | null;
  readonly state: string;
  readonly rule: string;
}

export interface VshellError {
  readonly status: string;
  readonly code: string;
}

export const quote = (text: string): string => `'${text.replaceAll("'", String.raw`'\''`)}'`;

export function agentHome(): string {
  const home = process.env['VSHELL_E2E_AGENT_HOME'];
  assert.ok(home !== undefined && home !== '', 'VSHELL_E2E_AGENT_HOME is set');
  return home;
}

// One fixed directory under the user's home, which claude already trusts there, so runs do not add trusted folders.
export function agentDirectory(): string {
  const directory = join(agentHome(), '.cache', 'vsc-shell', 'e2e-agent');
  mkdirSync(directory, { recursive: true });
  return directory;
}

// A fresh directory outside the home is one no agent trusts yet.
export const untrustedDirectory = (name: string): string => mkdtempSync(scratchFile(`${name}-`));

export const launch = (directory: string, command: string): string => `cd ${quote(directory)} && HOME=${quote(agentHome())} ${command}`;

export interface Vshell {
  ok<Reply>(args: string, outputName: string, limitMs?: number): Promise<Reply>;
  fails(args: string, outputName: string, limitMs?: number): Promise<VshellError>;
}

// Runs vshell in the caller's terminal; limitMs is how long the command itself may wait.
export function vshellIn(caller: vscode.Terminal): Vshell {
  const run = (args: string, outputName: string, limitMs: number): Promise<CommandOutput> => runInTerminalWithin(caller, `vshell ${args}`, { outputName, limitMs: limitMs + cliSlackMs });
  return {
    async ok<Reply>(args: string, outputName: string, limitMs = timeoutMs): Promise<Reply> {
      const { stdout, stderr, status } = await run(args, outputName, limitMs);
      assert.equal(status, '0', `vshell ${args} failed: ${stderr}`);
      return JSON.parse(stdout) as Reply;
    },
    async fails(args: string, outputName: string, limitMs = timeoutMs): Promise<VshellError> {
      const { stdout, stderr, status } = await run(args, outputName, limitMs);
      assert.equal(stdout, '', `vshell ${args} printed nothing on stdout`);
      return { status, code: (JSON.parse(stderr) as { error: { code: string } }).error.code };
    },
  };
}

export async function openCaller(location: vscode.TerminalEditorLocationOptions | vscode.TerminalLocation): Promise<vscode.Terminal> {
  await closeAllTerminals();
  const api = await vshellApi();
  const caller = await openTerminal({ ...api.relayTerminalOptions(), location });
  await waitFor(() => hasPaneLabel(caller), 'the caller labelled');
  return caller;
}

export async function startAgent(cli: Vshell, command: string, name: string): Promise<number> {
  return (await cli.ok<{ id: number }>(`pane new --command ${quote(command)}`, `${name}-new`)).id;
}

export const waitArgs = (id: number, until: string, limitMs: number): string => `pane wait --pane ${String(id)} --until ${until} --timeout ${String(limitMs)}`;

export async function screenLines(cli: Vshell, id: number, outputName: string): Promise<string[]> {
  return (await cli.ok<{ text: string }>(`pane read --pane ${String(id)} --lines 60`, outputName)).text.split('\n');
}
