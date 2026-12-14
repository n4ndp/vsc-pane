import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { spawn, type IPty } from 'node-pty';
import { agentNaming } from '../../src/domain/agent-process';
import { bundledManifests } from '../../src/domain/manifests/bundled';
import { ProtocolFailure, type WaitState } from '../../src/domain/protocol';
import { createAgentStates, type AgentStates, type PublishedState } from '../../src/extension/agents';
import { createScreenRegistry, type ScreenRegistry } from '../../src/extension/screens';
import { realPath } from '../../src/platform/processes';

const fixturesDir = join(__dirname, '..', '..', '..', 'test', 'fixtures', 'agents');
const columns = 100;
const rows = 30;
export const agentStartMs = 8000;

// A stand-in for claude named claude: it turns on bracketed paste, draws screens captured from the real agent, and
// reads a typed line as a screen name, "exit", "ignore" (no answer), or a prompt it answers after a second of work.
// A paste of "quit" makes it exit before Enter arrives.
export function writeFakeAgent(directory: string): string {
  const path = join(directory, 'claude');
  const screens = {
    idle: readFileSync(join(fixturesDir, 'claude-idle-after-answer-user.txt'), 'utf8'),
    blocked: readFileSync(join(fixturesDir, 'claude-bash-permission-user.txt'), 'utf8'),
  };
  writeFileSync(
    path,
    `const screens = ${JSON.stringify(screens)};
const titles = { idle: '\\u2733 Claude Code', working: '\\u2802 Claude Code', blocked: '\\u2733 Claude Code' };
const pasteStart = '\\u001b[200~';
const pasteEnd = '\\u001b[201~';
let answer = '';
const show = (name) => process.stdout.write('\\u001b]0;' + titles[name] + '\\u0007\\u001b[2J\\u001b[H' + answer + (screens[name] ?? screens.idle).replace(/\\n/g, '\\r\\n'));
const answerTo = (line) => {
  const text = line.replaceAll(pasteStart, '').replaceAll(pasteEnd, '');
  show('working');
  setTimeout(() => {
    answer = 'answered: ' + text + (line.startsWith(pasteStart) ? ' (bracketed)' : '') + '\\r\\n';
    show('idle');
  }, 1000);
};
const commands = { idle: () => show('idle'), working: () => show('working'), blocked: () => show('blocked'), exit: () => process.exit(0), ignore: () => undefined };
let typed = '';
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  typed += data;
  if (typed === pasteStart + 'quit' + pasteEnd) process.exit(0);
  const lines = typed.split('\\r');
  typed = lines.pop();
  lines.forEach((line) => (commands[line.replaceAll(pasteStart, '').replaceAll(pasteEnd, '')] ?? (() => answerTo(line)))());
});
process.stdout.write('\\u001b[?2004h');
show('idle');
setTimeout(() => process.exit(0), 30000);
`,
  );
  return path;
}

export interface Pane {
  readonly shell: IPty;
  readonly agents: AgentStates;
  readonly screens: ScreenRegistry;
}

// A real shell in a pseudo-terminal, its output mirrored into a screen as the extension does for a relay.
export function openPane(t: TestContext, directory: string): Pane {
  const shell = spawn('/bin/sh', [], { cols: columns, rows, cwd: directory, env: { PATH: '/usr/bin:/bin', HOME: directory } });
  const screens = createScreenRegistry();
  const owner = {};
  screens.attach(owner, shell.pid, { columns, rows, snapshot: '' });
  shell.onData((data) => {
    screens.write(owner, data);
  });
  const agents = createAgentStates({ screens, shellOf: () => shell.pid, manifests: bundledManifests, naming: agentNaming(bundledManifests, realPath) });
  t.after(() => {
    agents.dispose();
    shell.kill();
    screens.forget(shell.pid);
  });
  return { shell, agents, screens };
}

export interface WaitSettings {
  readonly timeoutMs?: number;
  readonly afterSeq?: number;
  readonly signal?: AbortSignal;
}

export const waitFor = (pane: Pane, accepted: readonly WaitState[], settings: WaitSettings = {}): Promise<PublishedState> =>
  pane.agents.waitFor(pane.shell.pid, accepted, { timeoutMs: settings.timeoutMs ?? agentStartMs, signal: settings.signal ?? new AbortController().signal, afterSeq: settings.afterSeq ?? 0 });

// The error code a request failed with, or "resolved" when it did not fail.
export async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof ProtocolFailure ? error.error.code : String(error);
  }
}
