import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { agentDirectory, agentStartMs, agyCommand, claudeCommand, launch, openCaller, quote, startAgent, vshellIn, waitArgs, type AgentStatus, type Vshell } from './agent-support';
import type { ListedPane } from './support';

// A supervisor agent delegates a small project to helper agents it starts on its own; its prompt names the task and
// vshell only, so the agents learn vshell from its help and skill. These runs spend model quota and take minutes, so
// they run only when named in VSHELL_E2E_ONLY, on the user profile, whose terminals carry the user's real home.
const supervisorTurnMs = 900000;

// Unattended agents run in auto mode, as the user's agy does; tools are allowed on the command line because claude asks
// the user to trust a project whose settings pre-approve them.
const allowedTools = ['vshell', 'test', 'python3', 'ls', 'cat', 'sleep', 'echo'].map((command) => `"Bash(${command}:*)"`).join(' ');
const claudeWorkerCommand = `${claudeCommand.replace('--permission-mode default', '--permission-mode auto')} --allowedTools ${allowedTools}`;

// Only the start commands of helper agents: which models to use and that the user's hooks and MCP servers stay out.
const projectInstructions = `# Agents in this project

Start helper agents with exactly these commands:

- claude: \`${claudeWorkerCommand}\`
- agy: \`${agyCommand}\`
`;

// The fixed agent directory is trusted by claude and agy, unlike its subdirectories, so each run empties it first.
function prepareProject(): string {
  assert.equal(process.env['VSHELL_E2E_PROFILE'], 'user', 'supervisor scenarios run on the user profile');
  const directory = agentDirectory();
  emptyDirectory(directory);
  writeFileSync(join(directory, 'CLAUDE.md'), projectInstructions);
  writeFileSync(join(directory, 'AGENTS.md'), projectInstructions);
  return directory;
}

function emptyDirectory(directory: string): void {
  for (const entry of readdirSync(directory)) rmSync(join(directory, entry), { recursive: true, force: true });
}

function unitTestsPass(directory: string): string {
  const run = spawnSync('python3', ['-m', 'unittest', 'discover', '-v'], { cwd: directory, encoding: 'utf8' });
  assert.equal(run.status, 0, `the project's tests pass:\n${run.stderr}`);
  return run.stderr;
}

const pythonFiles = (directory: string): string[] => readdirSync(directory).filter((name) => name.endsWith('.py'));

const integerLists = (text: string): number[][] => [...text.matchAll(/\[([\d,\s]+)\]/g)].map(([, items]) => (items ?? '').split(',').map((item) => Number(item.trim())));

// A run pane prints a list of 12 numbers and, after it, the same numbers in ascending order.
function showsSortedRun(text: string): boolean {
  const lists = integerLists(text.replaceAll('\n', ' ')).filter((list) => list.length === 12);
  return lists.some((before, index) => lists.slice(index + 1).some((after) => JSON.stringify(after) === JSON.stringify([...before].sort((a, b) => a - b))));
}

async function listedPanes(cli: Vshell, outputName: string): Promise<ListedPane[]> {
  return (await cli.ok<{ panes: ListedPane[] }>('pane list', outputName)).panes;
}

async function screenOf(cli: Vshell, id: number, outputName: string): Promise<string> {
  return (await cli.ok<{ text: string }>(`pane read --pane ${String(id)} --lines 200`, outputName)).text;
}

interface SupervisorStart {
  readonly directory: string;
  readonly command: string;
  readonly name: string;
}

async function startSupervisor(cli: Vshell, { directory, command, name }: SupervisorStart): Promise<number> {
  const supervisor = await startAgent(cli, launch(directory, command), name);
  const ready = await cli.ok<AgentStatus>(waitArgs(supervisor, 'idle', agentStartMs), `${name}-ready`, agentStartMs);
  assert.equal(ready.state, 'idle', JSON.stringify(ready));
  return supervisor;
}

interface Delegation {
  readonly supervisor: number;
  readonly prompt: string;
  readonly name: string;
}

async function delegate(cli: Vshell, { supervisor, prompt, name }: Delegation): Promise<void> {
  const done = await cli.ok<AgentStatus>(`pane prompt --pane ${String(supervisor)} --wait --timeout ${String(supervisorTurnMs)} --text ${quote(prompt)}`, `${name}-turn`, supervisorTurnMs);
  assert.equal(done.state, 'idle', `the supervisor finished its turn: ${JSON.stringify(done)}\n${await screenOf(cli, supervisor, `${name}-blocked`)}`);
}

async function panesShowing(cli: Vshell, candidates: readonly ListedPane[], shows: (text: string) => boolean): Promise<number[]> {
  const showing: number[] = [];
  for (const pane of candidates) {
    if (shows(await screenOf(cli, pane.id, `run-${String(pane.id)}`))) showing.push(pane.id);
  }
  return showing;
}

const runPanesBeside = (panes: readonly ListedPane[], agents: ReadonlyMap<number, string>, helper: number): ListedPane[] => {
  const column = panes.find((pane) => pane.id === helper)?.column;
  return panes.filter((pane) => pane.column === column && !agents.has(pane.id));
};

async function agentPanes(cli: Vshell, panes: readonly ListedPane[], name: string): Promise<Map<number, string>> {
  const agents = new Map<number, string>();
  for (const pane of panes) {
    const state = await cli.ok<AgentStatus>(`pane state --pane ${String(pane.id)}`, `${name}-state-${String(pane.id)}`);
    if (state.agent !== null) agents.set(pane.id, state.agent);
  }
  return agents;
}

// The user's own test (S6 of increment 5), with the prompt the user wrote.
const sortingPrompt =
  'Usa vshell para esto. Abre dos agentes ayudantes en terminales separadas: uno de claude y uno de agy. Que el claude implemente insertion sort y el agy merge sort, cada uno en Python, en este directorio y con sus tests. Cuando sus tests pasen, cada ayudante debe abrir otra terminal con vshell y ejecutar ahí su algoritmo sobre una lista de 12 números aleatorios, mostrando la lista antes y después de ordenarla. Al final, repórtame los resultados.';

async function supervisorClaudeDelegatesSorting(): Promise<void> {
  const directory = prepareProject();
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const supervisor = await startSupervisor(cli, { directory, command: claudeWorkerCommand, name: 'sorting-supervisor' });
  await delegate(cli, { supervisor, prompt: sortingPrompt, name: 'sorting' });
  const files = pythonFiles(directory);
  assert.ok(files.some((name) => name.includes('insertion')), `an insertion sort file in ${files.join(', ')}`);
  assert.ok(files.some((name) => name.includes('merge')), `a merge sort file in ${files.join(', ')}`);
  unitTestsPass(directory);
  const panes = await listedPanes(cli, 'sorting-list');
  const agents = await agentPanes(cli, panes, 'sorting');
  const helpers = [...agents].filter(([id]) => id !== supervisor);
  assert.deepEqual(helpers.map(([, agent]) => agent).sort(), ['agy', 'claude'], `helper agents in ${JSON.stringify(panes)}`);
  for (const [helper, agent] of helpers) {
    const runs = await panesShowing(cli, runPanesBeside(panes, agents, helper), showsSortedRun);
    assert.ok(runs.length > 0, `a run of the ${agent} helper as a tab in its group in ${JSON.stringify(panes)}`);
  }
  emptyDirectory(directory);
}

const fibonacciPrompt =
  'Usa vshell para esto. Abre un agente de claude en otra terminal y pídele que escriba en Python una función que devuelva los primeros 10 números de Fibonacci empezando en 0, con sus tests, y que la ejecute en otra terminal imprimiendo la lista. Al final, repórtame lo que imprimió.';

async function supervisorAgyDelegatesFibonacci(): Promise<void> {
  const directory = prepareProject();
  const caller = await openCaller({ viewColumn: vscode.ViewColumn.Active });
  const cli = vshellIn(caller);
  const supervisor = await startSupervisor(cli, { directory, command: agyCommand, name: 'fibonacci-supervisor' });
  await delegate(cli, { supervisor, prompt: fibonacciPrompt, name: 'fibonacci' });
  assert.ok(pythonFiles(directory).length >= 2, `a script and its tests in ${pythonFiles(directory).join(', ')}`);
  unitTestsPass(directory);
  const panes = await listedPanes(cli, 'fibonacci-list');
  const agents = await agentPanes(cli, panes, 'fibonacci');
  const helper = [...agents].find(([id, agent]) => id !== supervisor && agent === 'claude');
  assert.ok(helper, `a claude helper in ${JSON.stringify(panes)}`);
  const printed = await panesShowing(cli, runPanesBeside(panes, agents, helper[0]), (text) => text.replaceAll(/\s/g, '').includes('[0,1,1,2,3,5,8,13,21,34]'));
  assert.ok(printed.length > 0, `the printed list in a tab of the claude helper's group in ${JSON.stringify(panes)}`);
  emptyDirectory(directory);
}

export const supervisorScenarios = {
  supervisorClaudeDelegatesSorting,
  supervisorAgyDelegatesFibonacci,
};
