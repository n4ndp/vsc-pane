import { readFileSync, readlinkSync } from 'node:fs';

const initPid = 1;

// Signal 0 checks that a process exists without touching it; EPERM means it exists but belongs to someone else.
export function isProcessAlive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// The command name in /proc/<pid>/stat may contain spaces and parentheses, so fields are read after its last ')'.
function parentPidOf(processId: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${String(processId)}/stat`, 'utf8');
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    return Number.isSafeInteger(parent) ? parent : undefined;
  } catch {
    return undefined;
  }
}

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
