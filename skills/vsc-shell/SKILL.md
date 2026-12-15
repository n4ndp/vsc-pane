---
name: vsc-shell
description: "Control the terminals of a VS Code window through the vshell CLI of the vsc-shell extension: open and split panes, run commands, read output, start coding agents, prompt them and wait for their state. Use only when the user mentions vsc-shell or vshell, or asks to delegate work to another agent or run something in another terminal of this VS Code window. Requires VSHELL_SOCKET."
---

# vsc-shell

vsc-shell numbers the terminals of a VS Code window as panes, recognizes the coding agents `claude` and `agy` running in them, and exposes the window through the `vshell` CLI.

Before running any `vshell` command, check that this agent runs in a terminal of a window where vsc-shell is active:

```bash
test -n "${VSHELL_SOCKET:-}"
```

If the check fails, say that you are not running inside a vsc-shell terminal and stop.

## Learn the current CLI

The installed CLI is the authority for syntax. Read it before the first command:

```bash
vshell --help
```

Every command prints one JSON object on stdout. Errors print `{"error": {"code": "...", "message": "..."}}` on stderr and exit with status 2 for a usage error, 1 otherwise. Read pane ids and states from the responses; never predict them.

## Panes and ids

- Panes are numbered `1`, `2`, ... and a number is not reused while the window lives.
- `--pane <id>` defaults to the pane running `vshell`, so a command without it acts on the caller.
- `vshell pane list` returns `{"panes": [{"id", "label", "location", "column", "captured", "focused"}]}`; `location` is `editor` or `panel`.
- A pane with `"captured": false` was not started through vsc-shell: `read`, `state`, `wait` and `prompt` answer it with code `uncaptured`. Panes opened by `vshell` are always captured.
- `split` and `new` print `{"id": <id>}`, start in the directory of the pane they open next to, and leave the keyboard focus where it was, so opening a pane never takes the user's focus. One limit: when the user goes from a panel terminal back to the same file with the keyboard and has not typed or clicked in it yet, the focus returns to the panel terminal.
- `vshell pane focus --pane <id>` moves the keyboard focus to a pane; use it only when the user asks to see that pane.

## Choose the command

| Goal | Command |
| --- | --- |
| Open a pane beside a pane | `vshell pane split --direction right --command "<cmd>"` (`left`, `right`, `up`, `down`) |
| Open a pane as a tab in the same group | `vshell pane new --command "<cmd>"` |
| Show a pane to the user | `vshell pane focus --pane <id>` |
| Read what a pane shows | `vshell pane read --pane <id> --lines 120` or `--source visible` |
| Type text without Enter | `vshell pane send-text --pane <id> --text "<text>"` |
| Press keys | `vshell pane send-keys --pane <id> --keys "ctrl+c"` |
| Know the agent and its state | `vshell pane state --pane <id>` |
| Wait for an agent | `vshell pane wait --pane <id> --until idle,blocked --timeout 120000` |
| Submit a prompt to an idle agent | `vshell pane prompt --pane <id> --wait --text "<prompt>"` |

A panel pane cannot be split; use `pane new` next to it.

## Start and coordinate an agent

Honor a direction requested by the user. Otherwise open the first helper to the right and later ones `down` from a helper, so columns stay readable. Start the agent with the command the user asked for:

```bash
vshell pane split --direction right --command "claude"
```

Read the new id from `.id`, then wait until the agent is ready. While it starts its state is `unknown`:

```bash
vshell pane wait --pane <id> --until idle,blocked --timeout 60000
```

States: `idle` waits for a prompt, `working` runs a turn, `blocked` shows a dialog that needs an answer, `unknown` means no agent, an agent starting, or a screen no rule reads. A new directory often makes the agent ask whether to trust it, which reads as `blocked`.

Submit work with `pane prompt`. It pastes the text, presses Enter, and refuses with `agent_blocked`, `agent_busy` or `agent_not_ready` unless the agent is `idle`. With `--wait` it fails with `agent_prompt_stalled` when the agent does not start working within 5 s, then waits for `--until` (`idle,blocked` by default):

```bash
vshell pane prompt --pane <id> --wait --timeout 600000 --text "Write a Python insertion sort in sort.py with tests."
```

Pass long or multi-line prompts on standard input with `--text -`:

```bash
vshell pane prompt --pane <id> --wait --timeout 600000 --text - <<'EOF'
Implement merge sort in merge_sort.py.
Add tests and run them.
EOF
```

To run several agents in parallel, prompt each without `--wait`, then call `pane wait` on each one.

Read the answer once the wait settles:

```bash
vshell pane read --pane <id> --lines 120
```

If the answer does not fit, ask the agent to write it to a file and reply with the path, then read the file.

When a wait returns `blocked`, read the pane with `--source visible`, show the dialog to the user, and answer it with `send-keys` only after the user decides. A wait that fails with `agent_exited` means the agent left its pane; `pane_closed` means the pane closed. A timeout or a stalled prompt does not prove the prompt was lost: check `pane state` and `pane read` before submitting it again.

## Run an ordinary command in another pane

Open a command you run for your own work, such as tests or a demo, as a new tab in your own group, so it stays next to you; split only when the user asks for side-by-side panes:

```bash
vshell pane new --command "npm test"
vshell pane read --pane <id> --lines 80
```

`--command` is typed into the new pane's shell, which stays open afterwards. There is no wait for output: read again after a pause until the expected output or the shell prompt appears. To run another command in a pane you opened, type it and press Enter:

```bash
vshell pane send-text --pane <id> --text "npm run build"
vshell pane send-keys --pane <id> --keys enter
```

## Safety rules

- Target panes by ids taken from `vshell` responses or from the user; do not rely on which pane is focused.
- Do not answer an agent's dialog without the user's decision.
- Do not type into, interrupt or close panes you did not open unless the user asks.
- Use `pane prompt` for agents and `send-text` with `send-keys` for shells; do not send raw keystrokes to an agent that is not `idle`.
