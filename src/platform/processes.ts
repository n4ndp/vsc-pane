import { readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import type { ForegroundJob, ForegroundProcess } from '../domain/agent-process';

const initPid = 1;
// Herdr's FOREGROUND_TREE_SCAN_LIMIT: a pane with a huge process tree is not walked to the end on every probe.
const foregroundScanLimit = 512;
const statFields = { parentPid: 1, processGroup: 2, terminalProcessGroup: 5 } as const;

// Signal 0 checks that a process exists without touching it; EPERM means it exists but belongs to someone else.
export function isProcessAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

interface ProcessStat {
  readonly comm: string;
  readonly fields: readonly string[];
}

// The command name in /proc/<pid>/stat may contain spaces and parentheses, so fields are read after its last ')'.
function readStat(processId: number): ProcessStat | undefined {
  try {
    const stat = readFileSync(`/proc/${String(processId)}/stat`, 'utf8');
    return { comm: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')), fields: stat.slice(stat.lastIndexOf(')') + 2).split(' ') };
  } catch {
    return undefined;
  }
}

function statNumber(processId: number, field: number): number | undefined {
  const value = Number(readStat(processId)?.fields[field]);
  return Number.isSafeInteger(value) ? value : undefined;
}

const parentPidOf = (processId: number): number | undefined => statNumber(processId, statFields.parentPid);

// The terminal that runs a command is one of its ancestors: the relay or the shell VS Code started.
export function ancestorPids(processId: number): number[] {
  const ancestors: number[] = [];
  for (let current: number | undefined = processId; current !== undefined && current > initPid; current = parentPidOf(current)) {
    if (!isProcessAlive(current)) break;
    ancestors.push(current);
  }
  return ancestors;
}

export function workingDirectory(processId: number): string | undefined {
  try {
    return readlinkSync(`/proc/${String(processId)}/cwd`);
  } catch {
    return undefined;
  }
}

function readOrEmpty(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function childPids(processId: number): number[] {
  try {
    const tasks = readdirSync(`/proc/${String(processId)}/task`);
    return tasks.flatMap((task) => readOrEmpty(`/proc/${String(processId)}/task/${task}/children`).split(' ').filter((pid) => pid !== '').map(Number));
  } catch {
    return [];
  }
}

function groupMember(processId: number, groupId: number): ForegroundProcess | undefined {
  const stat = readStat(processId);
  if (stat === undefined || Number(stat.fields[statFields.processGroup]) !== groupId) return undefined;
  return { pid: processId, comm: stat.comm, argv: readOrEmpty(`/proc/${String(processId)}/cmdline`).split('\0').filter((arg) => arg !== '') };
}

// The members of a group are found among the descendants of its leader and of the pane's shell.
function groupMembers(groupId: number, shellPid: number): ForegroundProcess[] {
  const queue = [groupId, shellPid];
  const visited = new Set<number>();
  for (let next = queue.shift(); next !== undefined && visited.size < foregroundScanLimit; next = queue.shift()) {
    if (visited.has(next)) continue;
    visited.add(next);
    queue.push(...childPids(next));
  }
  return [...visited].flatMap((processId) => groupMember(processId, groupId) ?? []).sort((first, second) => first.pid - second.pid);
}

// The terminal's foreground process group is the job in control of the pane, whatever command line started it.
export function foregroundJob(shellPid: number): ForegroundJob | undefined {
  const groupId = statNumber(shellPid, statFields.terminalProcessGroup);
  if (groupId === undefined || groupId <= 0) return undefined;
  const processes = groupMembers(groupId, shellPid);
  return processes.length === 0 ? undefined : { groupId, processes };
}

export function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
