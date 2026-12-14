import { parseArgs } from 'node:util';
import { directions, isDirection, type Direction } from '../domain/protocol';

export type CliRequest =
  | { readonly method: 'pane.list' }
  | { readonly method: 'pane.split'; readonly direction: Direction; readonly pane: number | undefined; readonly command: string | undefined }
  | { readonly method: 'pane.new'; readonly pane: number | undefined; readonly command: string | undefined };

export type CliCommand = CliRequest | { readonly help: true } | { readonly error: { readonly code: 'usage'; readonly message: string } };

export const helpText = `vshell: talk to the terminals of this VS Code window

Usage:
  vshell pane list                         List the panes of this window as JSON
  vshell pane split --direction <side>     Open a pane in a new editor group on one side of a pane
        [--pane <id>] [--command <cmd>]    <side> is left, right, up or down
  vshell pane new [--pane <id>]            Open a pane as a new tab in the group of a pane
        [--command <cmd>]                  (in the panel when that pane is in the panel)
  vshell --help                            Show this help

Options:
  --pane <id>        The pane to open next to; defaults to the pane running vshell
  --command <cmd>    A command to run in the new pane

split and new print the new pane's id as JSON, start in the directory of the pane they
open next to, and leave the focus on the pane running vshell. A pane in the panel cannot
be split. Panes are numbered (1, 2, ...); numbers are not reused while the window lives.
Run vshell inside a terminal of a VS Code window where the vsc-shell extension is active.
`;

interface OptionValues {
  readonly direction?: string;
  readonly pane?: string;
  readonly command?: string;
}

type CommandReader = (values: OptionValues) => CliCommand;

const usage = (message: string): CliCommand => ({ error: { code: 'usage', message } });
const text = { type: 'string' } as const;

class UsageError extends Error {}

function paneId(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new UsageError('--pane takes a pane id such as 2');
  return Number(value);
}

function readSplit(values: OptionValues): CliCommand {
  const direction = values.direction;
  if (!isDirection(direction)) return usage(`"pane split" needs --direction ${directions.join('|')}`);
  return { method: 'pane.split', direction, pane: paneId(values.pane), command: values.command };
}

const commands: Readonly<Record<string, { readonly options: Readonly<Record<string, typeof text>>; readonly read: CommandReader }>> = {
  'pane list': { options: {}, read: () => ({ method: 'pane.list' }) },
  'pane split': { options: { direction: text, pane: text, command: text }, read: readSplit },
  'pane new': { options: { pane: text, command: text }, read: (values) => ({ method: 'pane.new', pane: paneId(values.pane), command: values.command }) },
};

// Unknown options and stray words are reported together, in the same words for every command.
function unexpectedArguments(args: readonly string[], options: Readonly<Record<string, typeof text>>): string[] {
  const { tokens } = parseArgs({ args: [...args], options, strict: false, allowPositionals: true, tokens: true });
  return tokens.flatMap((token) => {
    if (token.kind === 'positional') return [token.value];
    return token.kind === 'option' && !Object.hasOwn(options, token.name) ? [token.rawName] : [];
  });
}

function readOptions(name: string, args: readonly string[]): CliCommand {
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command === undefined) return usage(`unknown command "${name}"; run "vshell --help"`);
  const unexpected = unexpectedArguments(args, command.options);
  if (unexpected.length > 0) return usage(`unexpected arguments after "${name}": ${unexpected.join(' ')}`);
  try {
    const { values } = parseArgs({ args: [...args], options: command.options, strict: true, allowPositionals: false });
    return command.read(values);
  } catch (error) {
    if (error instanceof UsageError) return usage(error.message);
    if (!String((error as NodeJS.ErrnoException).code).startsWith('ERR_PARSE_ARGS_')) throw error;
    return usage(`"${name}": ${(error as Error).message}; run "vshell --help"`);
  }
}

export function parseCommand(argv: readonly string[]): CliCommand {
  const [group, action, ...rest] = argv;
  if (group === undefined || group === '--help' || group === '-h') return { help: true };
  return readOptions([group, action].filter((word) => word !== undefined).join(' '), rest);
}
