export type CliCommand = { readonly method: 'pane.list' } | { readonly help: true } | { readonly error: { readonly code: 'usage'; readonly message: string } };

export const helpText = `vshell: talk to the terminals of this VS Code window

Usage:
  vshell pane list     List the panes of this window as JSON
  vshell --help        Show this help

Panes are numbered (1, 2, ...); numbers are not reused while the window lives.
Run vshell inside a terminal of a VS Code window where the vsc-shell extension is active.
`;

const usage = (message: string): CliCommand => ({ error: { code: 'usage', message } });

export function parseCommand(argv: readonly string[]): CliCommand {
  const [group, action, ...rest] = argv;
  if (group === undefined || group === '--help' || group === '-h') return { help: true };
  if (group !== 'pane' || action !== 'list') return usage(`unknown command "${argv.slice(0, 2).join(' ')}"; run "vshell --help"`);
  if (rest.length > 0) return usage(`unexpected arguments after "pane list": ${rest.join(' ')}`);
  return { method: 'pane.list' };
}
