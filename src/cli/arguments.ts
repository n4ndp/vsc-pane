import { parseArgs } from 'node:util';
import { isKnownKey, unknownKeyMessage } from '../domain/keys';
import { directions, isDirection, type Direction, type ReadSource } from '../domain/protocol';

export type CliRequest =
  | { readonly method: 'pane.list' }
  | ({ readonly method: 'pane.read'; readonly pane: number | undefined } & ReadSource)
  | { readonly method: 'pane.send-text'; readonly pane: number | undefined; readonly text: string }
  | { readonly method: 'pane.send-keys'; readonly pane: number | undefined; readonly keys: readonly string[] }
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
  vshell pane read [--pane <id>]           Print the text of a pane as JSON
        [--lines <n>] [--source <src>]     <src> is recent (the last <n> lines, 80 by default)
                                           or visible (the rows on screen)
  vshell pane send-text --text <text>      Type text into a pane without pressing Enter
        [--pane <id>]                      --text - reads the text from standard input
  vshell pane send-keys --keys "<key> ..." Press keys in a pane, in order
        [--pane <id>]
  vshell --help                            Show this help

Options:
  --pane <id>        The pane to act on or open next to; defaults to the pane running vshell
  --command <cmd>    A command to run in the new pane

split and new print the new pane's id as JSON, start in the directory of the pane they
open next to, and leave the focus on the pane running vshell. A pane in the panel cannot
be split. read joins the rows of a wrapped line and answers with code "uncaptured" for
panes not started with the vsc-shell profile. send-text and send-keys print the pane's id.
Keys: enter, esc, tab, shift+tab, space, backspace, delete, pageup, pagedown, up, down,
left, right, home, end, ctrl+<letter>, alt+<key>; arrows, home and end follow the
application cursor mode of the pane. Panes are numbered (1, 2, ...); numbers are not
reused while the window lives.
Run vshell inside a terminal of a VS Code window where the vsc-shell extension is active.
`;

interface OptionValues {
  readonly direction?: string;
  readonly pane?: string;
  readonly command?: string;
  readonly lines?: string;
  readonly source?: string;
  readonly text?: string;
  readonly keys?: string;
}

const defaultReadLines = 80;
// As for other command-line tools, a dash in place of the text means standard input.
export const standardInputText = '-';

// The newline that ends piped text is dropped, so the text is typed without pressing Enter.
export const typedText = (standardInput: string): string => standardInput.replace(/\r?\n$/, '');

type CommandReader = (values: OptionValues) => CliCommand;

const usage = (message: string): CliCommand => ({ error: { code: 'usage', message } });
const text = { type: 'string' } as const;

class UsageError extends Error {}

const isCount = (value: string): boolean => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));

function paneId(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!isCount(value)) throw new UsageError('--pane takes a pane id such as 2');
  return Number(value);
}

function lineCount(lines: string | undefined): number {
  if (lines === undefined) return defaultReadLines;
  if (!isCount(lines)) throw new UsageError('--lines takes a number of lines such as 20');
  return Number(lines);
}

function readSourceOf({ source, lines }: OptionValues): ReadSource {
  if (source === 'visible' && lines !== undefined) throw new UsageError('--lines applies to --source recent only');
  if (source === 'visible') return { source };
  if (source !== undefined && source !== 'recent') throw new UsageError('--source takes recent or visible');
  return { source: 'recent', lines: lineCount(lines) };
}

function readSendText({ pane, text }: OptionValues): CliCommand {
  if (text === undefined || text === '') return usage('"pane send-text" needs --text <text>');
  return { method: 'pane.send-text', pane: paneId(pane), text };
}

function readSendKeys({ pane, keys }: OptionValues): CliCommand {
  const names = keys?.split(/\s+/).filter((name) => name !== '') ?? [];
  if (names.length === 0) return usage('"pane send-keys" needs --keys "<key> ..."');
  const unknown = names.find((name) => !isKnownKey(name));
  if (unknown !== undefined) return usage(unknownKeyMessage(unknown));
  return { method: 'pane.send-keys', pane: paneId(pane), keys: names };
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
  'pane read': { options: { pane: text, lines: text, source: text }, read: (values) => ({ method: 'pane.read', pane: paneId(values.pane), ...readSourceOf(values) }) },
  'pane send-text': { options: { pane: text, text }, read: readSendText },
  'pane send-keys': { options: { pane: text, keys: text }, read: readSendKeys },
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
