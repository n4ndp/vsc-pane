# vsc-shell

Let coding agents open, split, and talk to terminals inside VS Code.

A VS Code extension plus a small CLI, `vshell`, that agents such as Claude Code call to open terminals next to the editor, type into them, and read their output, without leaving the editor.

Status: early prototype, Linux only.

## What you can do

Every terminal of the window gets a number, shown in its tab together with what runs in it, for example `2 · Fix login bug · vsc-pane`. From any terminal of the window:

```console
$ vshell pane list                                   # list the panes as JSON
$ vshell pane split --direction right                # open a pane beside this one
$ vshell pane split --direction down --pane 2 --command "npm test"
$ vshell pane new --pane 2                           # open a pane as a new tab next to pane 2
$ vshell pane focus --pane 2                         # move the keyboard focus to pane 2
$ vshell pane read --pane 2 --lines 20               # read the last lines of pane 2
$ vshell pane send-text --pane 2 --text "git status" # type text without pressing Enter
$ vshell pane send-keys --pane 2 --keys enter        # press keys: enter, up, ctrl+c, ...
$ vshell pane prompt --pane 2 --wait --text "go on"  # prompt the agent in pane 2, wait for its answer
```

Opening a pane leaves the keyboard focus where it was. Panes can live in the editor area or in the terminal panel. Run `vshell --help` for every option.

## Keybindings

The extension adds Herdr-style keybindings that also work while a terminal has the focus. `h`, `j`, `k` and `l` stand for left, down, up and right.

| Keys | Action |
| --- | --- |
| `ctrl+alt+n` | Open a terminal as a new tab |
| `ctrl+alt+h/j/k/l` | Open a terminal in a new editor group on that side |
| `alt+h/j/k/l` | Focus the editor group on that side |
| `alt+shift+h/j/k/l` | Move the active editor group to that side |
| `ctrl+alt+z` | Maximize or restore the active editor group |
| `ctrl+alt+x` | Close the active tab |

They work in a focused terminal because the extension lists their commands in `terminal.integrated.commandsToSkipShell`. A value of that setting in your own settings replaces the extension's list, so add `runCommands` and the `workbench.action.*` commands above to it.

## Get started

Run **vsc-shell: Use as Default Terminal Profile** from the Command Palette and confirm. New terminals then start through vsc-shell, keep their number across window reloads, and can be read by `vshell pane read`.

## Agent skill

The `vsc-shell` skill teaches coding agents to use `vshell`. Install it for Claude Code and other agents with `npx skills add n4ndp/vsc-pane --skill vsc-shell -g`, or let an agent read it with `vshell --skill`, which prints the copy that matches the installed extension.

## Development

```console
npm install
npm run lint
npm run test:unit
npm run test:integration
npm run test:e2e          # opens real VS Code windows; or: npm run test:e2e -- user | clean
```

`VSHELL_E2E_ONLY=<scenario>[,<scenario>]` runs only those end-to-end scenarios, and `VSHELL_E2E_KEEP=1` keeps their scratch directory. The supervisor scenarios, where an agent delegates a small project to helper agents it starts with `vshell`, run only when named there and on the `user` profile, because they spend model quota: `VSHELL_E2E_ONLY=supervisorClaudeDelegatesSorting,supervisorAgyDelegatesFibonacci npm run test:e2e -- user`.
