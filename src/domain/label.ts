// Port of the user's Herdr mod (~/.config/herdr-app/mods/n4ndp-herdr/title.js), so tabs read the same in both tools.

export interface Program {
  readonly name: string;
  readonly shell: boolean;
  readonly agent: boolean;
}

export interface PaneLabelInput {
  readonly id: number;
  readonly title: string;
  readonly program: Program;
  readonly cwd: string;
  readonly home: string;
}

const shells = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'nu', 'xonsh', 'elvish', 'pwsh', 'powershell']);
const agents = new Set(['claude', 'agy', 'codex', 'gemini', 'opencode']);
const genericNames = new Set(['shell', 'terminal', 'node', 'agent', 'coding agent', 'claude', 'claude code']);

const shellPrompt = /^[^\s@]+@[^\s@:]+:\S*$/;
const shellInFolder = /^(\S+) in .+$/;
const leadingGlyphs = /^[^\p{L}\p{N}~/.]+/u;
const controlCharacters = /\p{Cc}/gu;
const wrapping = /^[([{"']+|[)\]}"',;:]+$/g;
const dash = String.raw`\s*[-–—|:]\s*`;

export const labelSeparator = ' · ';

export function paneIdOfLabel(label: string): number | undefined {
  const match = /^(\d+)(?:[ \u00a0]·[ \u00a0]|$)/.exec(label);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

const sameText = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
const isLocation = (word: string): boolean => /^(~$|~\/|\/)/.test(word.replace(wrapping, ''));

export function programOf(processName: string): Program {
  const name = processName.slice(processName.lastIndexOf('/') + 1).replace(/^-/, '');
  return { name, shell: shells.has(name), agent: agents.has(name) };
}

function isGeneric(text: string, program: Program): boolean {
  const value = text.toLowerCase();
  return genericNames.has(value) || shells.has(value) || sameText(program.name, value);
}

function withoutProgramName(text: string, program: Program): string {
  const name = escapeRegExp(program.name);
  return text.replace(new RegExp(`^${name}${dash}|${dash}${name}$`, 'i'), '');
}

export function activity(title: string, program: Program): string {
  const words = title
    .replace(controlCharacters, '')
    .replace(leadingGlyphs, '')
    .split(/\s+/)
    .filter((word) => word !== '' && !isLocation(word));
  const text = withoutProgramName(words.join(' '), program);
  if (text === '' || shellPrompt.test(text) || isGeneric(text, program)) return '';
  const shellIn = shellInFolder.exec(text);
  return shellIn?.[1] !== undefined && isGeneric(shellIn[1], program) ? '' : text;
}

export function folderOf(cwd: string, home: string): string {
  const path = cwd.replace(/\/+$/, '');
  if (path === '' || path === home.replace(/\/+$/, '')) return '';
  return path.slice(path.lastIndexOf('/') + 1);
}

function titleOf(title: string, program: Program, folder: string): string {
  const doing = activity(title, program);
  if (doing !== '') return doing;
  const fallback = program.shell || program.agent ? [folder, program.name] : [program.name, folder];
  return fallback.find((part) => part !== '') ?? 'Terminal';
}

export function paneLabel({ id, title, program, cwd, home }: PaneLabelInput): string {
  const folder = folderOf(cwd, home);
  const text = titleOf(title, program, folder);
  const place = folder !== '' && !sameText(folder, text) ? folder : '';
  return [String(id), text, place].filter((part) => part !== '').join(labelSeparator);
}
