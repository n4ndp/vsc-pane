import { manifestNamed, type CompiledManifest } from './detection';

export interface ForegroundProcess {
  readonly pid: number;
  readonly comm: string;
  readonly argv: readonly string[];
}

export interface ForegroundJob {
  readonly groupId: number;
  readonly processes: readonly ForegroundProcess[];
}

export interface AgentNaming {
  // Answers the agent id for a program name, or undefined when no manifest knows it.
  readonly agentOf: (name: string) => string | undefined;
  // Answers the real path of a file, or undefined when it does not exist.
  readonly realPath: (path: string) => string | undefined;
}

export const agentNaming = (manifests: readonly CompiledManifest[], realPath: (path: string) => string | undefined): AgentNaming => ({
  agentOf: (name) => manifestNamed(manifests, programName(name))?.id,
  realPath,
});

const evalFlags = ['-e', '--eval', '-p', '--print'];
const valueOptions = new Set(['-r', '--require', '--loader', '--import', '--experimental-loader', '--inspect-port', '-W', '-X', '-S', '-L', '-o']);
const nameSuffixes = ['.exe', '.cmd', '.bat', '.ps1', '.js'];
const genericPrograms = new Set(['sh', 'bash', 'zsh', 'fish', 'tmux', 'node', 'bun', 'cmd', 'powershell', 'pwsh']);
const shells = new Set(['sh', 'bash', 'zsh', 'fish']);

const basename = (path: string): string => path.split(/[/\\]/).findLast((component) => component !== '') ?? path;

// Herdr's normalized_agent_lookup_name: names compare lowercased, without a script or executable suffix.
export function lookupName(name: string): string {
  const lower = name.trim().toLowerCase();
  const suffix = nameSuffixes.find((candidate) => lower.endsWith(candidate));
  return suffix === undefined ? lower : lower.slice(0, -suffix.length);
}

// Herdr's lookup reads the last path component of the normalized name.
export const programName = (name: string): string => basename(lookupName(name));

// As Rust's Path::components, the root of an absolute path counts as a component.
const pathComponents = (path: string): number => (path.startsWith('/') ? 1 : 0) + path.split(/[/\\]/).filter((component) => component !== '').length;

const isPython = (name: string): boolean => name === 'python' || /^python\d+(?:\.\d+)*$/.test(name);

const isGenericProgram = (name: string): boolean => {
  const program = lookupName(basename(name));
  return isPython(program) || genericPrograms.has(program);
};

// A code option may carry its value in the same argument: -ecode or --eval=code.
const flagMatches = (arg: string, flags: readonly string[]): boolean =>
  flags.some((flag) => arg === flag || (!flag.startsWith('--') && arg.startsWith(flag) && arg.length > flag.length) || (flag.startsWith('--') && arg.startsWith(`${flag}=`)));

function agentOfPath(token: string, naming: AgentNaming): string | undefined {
  const path = token.replace(/^["']+|["']+$/g, '');
  if (path === '' || path.startsWith('-')) return undefined;
  const named = naming.agentOf(basename(path));
  if (named !== undefined || pathComponents(path) < 2) return named;
  const resolved = naming.realPath(path);
  return resolved === undefined ? undefined : naming.agentOf(basename(resolved));
}

// The first argument that is not an option is the script the runtime runs; codeFlags (-e, -c, -m) run no script file.
function scriptAgent(argv: readonly string[], codeFlags: readonly string[], naming: AgentNaming): string | undefined {
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--') return agentOfPath(argv[index + 1] ?? '', naming);
    if (flagMatches(arg, codeFlags)) return undefined;
    if (!arg.startsWith('-')) return agentOfPath(arg, naming);
    if (valueOptions.has(arg)) index += 1;
  }
  return undefined;
}

function wrappedAgent(runtime: string, argv: readonly string[], naming: AgentNaming): string | undefined {
  const program = lookupName(basename(runtime));
  if (program === 'node' || program === 'bun') return scriptAgent(argv, evalFlags, naming);
  if (isPython(program)) return scriptAgent(argv, ['-c', '-m'], naming);
  return shells.has(program) ? scriptAgent(argv, ['-c'], naming) : undefined;
}

// A program that rewrites its command line may leave the whole line in argv[0], so its first word is read too.
function commandLineAgent(argv: readonly string[], naming: AgentNaming): string | undefined {
  const firstWord = argv.join(' ').trim().split(/\s+/)[0] ?? '';
  return agentOfPath(argv[0] ?? '', naming) ?? agentOfPath(firstWord, naming);
}

// Herdr's normalized_process_name: a runtime or shell is named after the script it runs, so `node /path/claude` is claude.
// Unlike Herdr, the runtime is also recognized from argv[0], because Node 24 names its main thread "MainThread" and the
// command name no longer says node.
function processName(process: ForegroundProcess, naming: AgentNaming): string {
  const effective = process.comm;
  const runtime = [effective, process.argv[0] ?? ''].find(isGenericProgram);
  const wrapped = runtime === undefined ? undefined : wrappedAgent(runtime.toLowerCase(), process.argv, naming);
  if (wrapped !== undefined) return wrapped;
  if (naming.agentOf(effective) !== undefined) return effective;
  return commandLineAgent(process.argv, naming) ?? effective;
}

// A process named by its script outranks one named by itself, which outranks a bare runtime or shell.
function priority(process: ForegroundProcess, name: string): number {
  if (name.toLowerCase() !== process.comm.toLowerCase()) return 3;
  return isGenericProgram(name) ? 1 : 2;
}

// Herdr's identify_agent_process_in_job: the group leader decides when it is an agent; otherwise the best-ranked
// member does, the lower pid winning a tie.
export function identifyAgent(job: ForegroundJob, naming: AgentNaming): string | undefined {
  const leader = job.processes.find((process) => process.pid === job.groupId);
  const leaderAgent = leader === undefined ? undefined : naming.agentOf(processName(leader, naming));
  if (leaderAgent !== undefined) return leaderAgent;
  const ranked = job.processes.flatMap((process) => {
    const name = processName(process, naming);
    const agent = naming.agentOf(name);
    return agent === undefined ? [] : [{ agent, rank: priority(process, name) }];
  });
  return ranked.reduce<{ agent: string; rank: number } | undefined>((best, candidate) => (best !== undefined && best.rank >= candidate.rank ? best : candidate), undefined)?.agent;
}
