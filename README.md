# vsc-shell

Let coding agents open, split, and talk to terminals inside VS Code.

A VS Code extension plus a small CLI (`vshell`) that agents such as Claude Code can call to open terminals next to the editor, send text to them, and read their output, without leaving the editor.

Status: early prototype.

## What works today

- **Pane ids and live tab labels.** Every terminal of the window gets a number (`1`, `2`, ...) that is not reused while the window lives. Terminals started through vsc-shell show `id · title · place` in their tab, for example `2 · Fix login bug · vsc-pane`, and the label follows the program's own title and folder without moving focus. A tab you rename yourself keeps your name. Terminals of other profiles show only their number.
- **`vshell pane list`** prints the panes of the window as JSON.
- **`vshell pane split`** opens a pane in a new editor group to the left, right, top or bottom of a pane.
- **`vshell pane new`** opens a pane as a new tab in the group of a pane.

Linux only for now.

## Use vsc-shell for new terminals

Run **vsc-shell: Use as Default Terminal Profile** from the Command Palette and confirm. It adds a `vsc-shell` profile to `terminal.integrated.profiles.linux` in your user settings, keeps your other profiles, and makes it the default. New terminals then start your usual shell through the vsc-shell relay and keep their pane id across window reloads. When the extension or VS Code moves to another path, the extension updates that profile on its next start.

## CLI

`vshell` is on `PATH` in every terminal of a window where the extension is active.

```console
$ vshell pane list
{
  "panes": [
    {
      "id": 1,
      "label": "1 · Fix login bug · vsc-pane",
      "location": "editor",
      "column": 1,
      "captured": true,
      "focused": true
    },
    {
      "id": 2,
      "label": "2",
      "location": "panel",
      "captured": false,
      "focused": false
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `id` | Pane number, stable while the window lives |
| `label` | Tab label as shown by VS Code |
| `location` | `editor` (with its `column`), `panel`, or `unknown` when two editor tabs share the label |
| `captured` | `true` when the pane runs through the vsc-shell relay |
| `focused` | `true` for the active terminal |

### Open panes

```console
$ vshell pane split --direction right
{
  "id": 3
}
$ vshell pane split --direction down --pane 3 --command "npm test"
$ vshell pane new --pane 3
```

| Option | Meaning |
| --- | --- |
| `--direction` | `left`, `right`, `up` or `down`; required by `split` |
| `--pane <id>` | The pane to open next to; defaults to the pane running `vshell` |
| `--command <cmd>` | A command to run in the new pane once it is ready |

Both commands start the new pane through the vsc-shell relay, in the working directory of the pane they open next to, print its id, and leave the focus on the pane that ran `vshell`. `split` adds an editor group; a pane in the terminal panel cannot be split. `new` adds a tab to the pane's editor group, also when VS Code has locked that group, or a terminal to the panel when the pane is in the panel. Requests that arrive together run one after another.

| Error code | Cause |
| --- | --- |
| `unknown_caller` | `vshell` does not run in a terminal of this window |
| `unknown_pane` | No pane has the `--pane` id |
| `anchor_in_panel` | `split` next to a pane in the terminal panel |
| `anchor_not_found` | Another tab has the same label as the pane, so its tab cannot be found |
| `timeout` | The new pane did not attach in time; it is closed again |

Errors go to stderr as `{"error":{"code":"...","message":"..."}}`; usage errors exit with 2, other failures with 1.

## Development

```console
npm install
npm run lint
npm run test:unit
npm run test:integration  # the relay in a real PTY
npm run test:e2e          # both shell profiles; or: npm run test:e2e -- user | clean
```

End-to-end tests open real VS Code windows (`/usr/share/code/code`, or `VSHELL_E2E_CODE`) with a scratch user-data directory: the `user` profile uses your settings, keybindings, extensions and `.bashrc`; the `clean` profile uses a home with a stock `.bashrc`. Set `VSHELL_E2E_KEEP=1` to keep the scratch directory, and `VSHELL_E2E_ONLY=<scenario>[,<scenario>]` to run only those scenarios without the window reload.
