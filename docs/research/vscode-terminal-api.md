# VS Code terminal API: what an agent can and cannot do

Source: [`vscode.d.ts`](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.d.ts) on `main`, read 2026-12-13.
Status per operation: **verified** (stated in the API), **assumption** (needs a playground test), **gap** (not covered by the stable API).

## Open a terminal in the editor area — verified

`window.createTerminal({ location })` accepts:

- `TerminalLocation.Editor`
- `TerminalEditorLocationOptions { viewColumn, preserveFocus? }`: `viewColumn` creates missing columns up to `Nine`; `ViewColumn.Beside` opens next to the active editor; `preserveFocus: true` keeps the user's focus.
- `TerminalSplitLocationOptions { parentTerminal }`: "split this terminal beside" its parent, in the panel or the editor area.

Limits:

- `viewColumn` only expresses columns. Opening above or below needs the workbench commands `workbench.action.newGroupBelow` / `newGroupAbove`, which act on the focused group.
- **Assumption:** in the editor area, `parentTerminal` creates a new group rather than a tab. Not stated; test it.

## Layout observations — spike 01 (VS Code 1.150.0)

- `ViewColumn.Beside` inserts a new group immediately right of the active group, even when a group already exists there; it does not add a tab to that group.
- `newGroupBelow` followed by `createTerminal` at `ViewColumn.Active` places the terminal in the new lower group.
- `newGroupRight` from an empty editor area leaves an empty group on the left. vsc-shell must decide what splitting means when no terminal exists.
- `window.tabGroups.all` is in creation order. `TabGroup.viewColumn` is the spatial order and is renumbered when a group is inserted.
- `vscode.getEditorLayout` returns a tree without IDs. Its leaves, in depth-first order, match groups sorted by `viewColumn`. Root `orientation: 0` lays groups side by side; a nested node holds groups stacked in the other direction. Confirmed with a nested node in the last column and in a middle column.
- A terminal named by the extension keeps its tab label after the shell sets a title with `printf '\e]0;title\a'`.
- `workbench.editor.autoLockGroups` locks a group when a terminal editor opens as its first editor and more than one group exists. Locked groups are skipped by default, so `createTerminal` at `ViewColumn.Active` from a locked group opens the tab in another, unlocked group. Groups created by a split are locked; the single group created by `Ctrl+Alt+N` with one group open is not.
- The extension API does not expose a group's lock state. `workbench.action.lockEditorGroup`, `unlockEditorGroup`, and `toggleEditorGroupLock` exist and act on the active group.
- Adding a tab to a locked group works with: `terminal.show()` on a terminal of that group, `unlockEditorGroup`, `createTerminal` at `ViewColumn.Active`, `lockEditorGroup`. Observed manually once, then in an automated scenario with tabs added to a nested group and to a side group; both groups stayed locked afterwards (a probe tab created at `ViewColumn.Active` without unlocking landed in another group). The automated scenario waits for each tab to appear before the next step.
- New tabs are inserted right after the group's active tab. `TabGroup.tabs` is in visual order.
- `TabInputTerminal` has no properties. `Tab.label` equals the terminal `name` when the extension sets one. Terminals opened by the user are labelled with the shell name (`bash`), so labels do not identify them.

## Running scenarios against a real VS Code

`code` forwards to an already running instance, which ignores the caller's environment. A separate instance started with `--user-data-dir` and `--extensions-dir` pointing to scratch directories receives the environment, does not touch the user's windows, and can load copies of the user's `settings.json` and `keybindings.json`.

## Send text — verified

`Terminal.sendText(text, shouldExecute?)`.

## Identify each terminal — verified, with a catch

`ExtensionContext.environmentVariableCollection` applies variables to every terminal created afterwards, including the ones the user opens by hand. It is one collection per extension, so every terminal gets the same value: useful for a socket path, not for a per-terminal ID.

Terminals the extension creates can receive their own variables through `TerminalOptions.env`.

**Verified (spike 02, Linux):** the CLI finds its own terminal by walking its parent processes through `/proc/<pid>/stat` and matching `Terminal.processId`. It works through intermediate processes (`bash -c`, and Claude Code's Bash tool).

## CLI to extension — spike 02 (VS Code 1.150.0, Linux)

- The extension listens on a Unix socket and publishes its path to every terminal with `environmentVariableCollection.replace`; it puts the CLI on `PATH` with `environmentVariableCollection.prepend`. Each window runs its own extension host, so each window has its own socket.
- Protocol: one JSON request per connection, `{ method, params, ancestorPids }`, answered with `{ ok, result }` or `{ ok, error }`.
- Terminals opened by the user can be given an ID as tab label with `workbench.action.terminal.renameWithArg` (`{ name }`), right after `onDidOpenTerminal`. The command renames `TerminalService.activeInstance`, which prefers the terminal holding keyboard focus over the API's `window.activeTerminal`: after `show()` on a panel terminal, focus can stay in an editor terminal, which then gets the name. Focusing the panel first (`workbench.action.terminal.focus`) and checking `Terminal.name` afterwards (it follows renames) makes it reliable (spike 03 round 1). After a window reload every relay terminal comes back with the same name (the relay's process name), so the target's own tab cannot be told apart by label: the rename waits until focus has rested 400 ms on the terminal just shown, comparing against the live `Terminal.name`, which changes from the profile name to the process name while a terminal starts. A label the user changes is restored before the label is used again. When relay terminals sit in both the editor and the panel during a reload, labels cannot be told apart at all; `pane list` then reports those panes as `location: "unknown"` instead of failing.
- Splitting next to the calling terminal requires waiting until `tabGroups.activeTabGroup.activeTab` is the caller's tab after `terminal.show()`. Waiting for `window.activeTerminal` is not enough: it can already point at the caller while another group still has focus, and the split lands next to the wrong group.
- `split --command <cmd>` runs `<cmd>` in the new terminal with `sendText`.
- One split mechanism for all four directions: focus the anchor's group, run `workbench.action.newGroup{Left,Right,Above,Below}` (the same commands as the user's keybindings), create the terminal at `ViewColumn.Active`, return focus to the caller. Verified in three runs with an automated scenario: each new pane shares the expected edge with its anchor and overlaps it on the other axis.
- `pane list` reports each pane's rect (left, top, width, height as fractions of the editor area), computed from the `vscode.getEditorLayout` tree, so an agent can derive neighbours.
- Claude Code, running in a terminal with `--allowedTools "Bash(vshell:*)"` and only `vshell --help` as documentation, split the editor and launched `agy` in the new terminal.
- With `split --pane <id>` (split next to another terminal), Claude Code built "left half: itself; right half: `agy` on top, `claude` below" from a natural-language request and `vshell --help` alone, in 4 commands.
- Claude reported that `pane list` gives only `viewColumn`, so it could not confirm that p3 was below p2. `pane list` must report spatial position (derived from `vscode.getEditorLayout`), not just the column number.
- With two `claude` sessions in one window, the Claude Code VS Code extension attaches its IDE integration to one of them ("Visual Studio Code switched to another Claude Code session"). Only one Claude session per window gets IDE features.
- An isolated instance launched from inside a Claude Code session inherits its `CLAUDE*` variables, and a `claude` started in its terminals behaves as a child session. Unset them before launching.
- Agents ask for folder trust once per folder (`agy`: "Do you trust the contents of this project?"); `agy --help` lists no option to skip it.
- The isolated instance restores the previous session (terminals, locked groups) unless its `workspaceStorage` and `Backups` directories are removed before each run.

## Read output — spike 03 (VS Code 1.150.0, Linux)

The stable API has no whole-buffer read: `onDidWriteTerminalData` is proposed and its file states "we don't intend on promoting it to stable" (#78502). `Terminal.dimensions` is also proposed (#55718).

**Rejected: shell integration as the byte source.** `TerminalShellExecution.read()` only streams data after the shell reports `OSC 633;C`. With an array `PROMPT_COMMAND` (oh-my-posh does this), VS Code's bash script assigns `PROMPT_COMMAND=__vsc_prompt_cmd_original`, which replaces only element `[0]`; the other elements trip its DEBUG-trap preexec, so `633;C` arrives after the command ends. Observed: the first command of every terminal is not captured and later `commandLine` values include output. `shellIntegration.executeCommand()` behaves the same. A default `.bashrc` works.

**Adopted: a PTY relay as the terminal process.** `vshell-host` is launched by VS Code as the terminal's process (a contributed terminal profile, also used by `split`). It spawns `$SHELL` in its own PTY with `node-pty`, relays bytes unchanged, and mirrors data and size to the extension over the socket. This is the Herdr model (own the PTY) inside VS Code:

- Bytes and size are exact and independent of the user's shell configuration; verified with the user's `.bashrc` and with `/etc/skel/.bashrc`. Socket readers must decode with `setEncoding('utf8')`: decoding each chunk separately turned multi-byte characters split across chunks into U+FFFD (judgment day round 1).
- The relay runs on VS Code's own Electron (`process.execPath` of the extension host, `ELECTRON_RUN_AS_NODE=1`, removed again for the inner shell). `node-pty` 1.1.0 is an N-API build and loads there (Electron 43.8.13, Node 24.22.3, ABI 148), so no Node on `PATH` is needed; the CLI uses the same binary through a `sh` wrapper (about 15 ms slower to start than `node`).
- VS Code does not inject shell integration into a terminal whose process is not a shell ("Shell integration cannot be enabled for executable node"). The relay injects VS Code's own scripts (`<appRoot>/out/vs/workbench/contrib/terminal/common/scripts`, an internal path) the way VS Code does: bash `--init-file` with `VSCODE_INJECTION=1`, zsh a temporary `ZDOTDIR` holding the four `shellIntegration-*.zsh` files with `USER_ZDOTDIR`, fish `--init-command`. `Terminal.shellIntegration` then becomes available for bash, zsh and fish.
- The socket lives in `$XDG_RUNTIME_DIR/vsc-shell/` (0700, socket 0600), and every connection must present a per-workspace token from `environmentVariableCollection`. The first live relay connection owns its terminal; a second claim is refused.
- The extension rebuilds each screen with `@xterm/headless`; the agent is the foreground process group of the inner shell (`tpgid` in `/proc/<pid>/stat`), which also covers `cd dir && agy`.
- VS Code's pty host owns the relay, so it survives `workbench.action.reloadWindow` with the same PID. The socket path and a host PID → pane id map live in `workspaceState`; the relay reconnects every second and sends a serialized snapshot of its own headless screen (`@xterm/addon-serialize`: alternate buffer, cursor, modes) plus the title, because Claude Code does not repaint on `SIGWINCH` without a size change.
- Terminals opened by the user lose their renamed label on reload (they come back named after the process); the PID map restores the id and the label.

## Input — spike 03

`Terminal.sendText(text, false)` writes raw bytes to the process: keys are encoded as terminal sequences (`esc` → `\x1b`, arrows honour application cursor mode), prompts are wrapped in bracketed paste when the application enabled mode 2004 (with any `ESC[201~` inside the text removed, so the text cannot end the paste early), and Enter follows after 300 ms (Herdr's delay). Key names cover `shift+tab`, `delete`, `home`, `end`, `pageup`, `pagedown`, `ctrl+<letter>` and `alt+<key>`.

## Know when an agent finished answering — spike 03

Adopted Herdr's screen-manifest model with its manifests converted verbatim from TOML (`claude` 17 rules, `antigravity` 6). Herdr hooks were removed after stale-state bugs (Esc does not fire `Stop`), so hooks are not used. Semantics that must match Herdr (round 1 found the first port diverged):

- Regexes are Rust syntax: case-sensitive unless they start with `(?i)`, `^` anchors the text unless `(?m)`; `\x{…}` becomes `\u{…}` and `\z` becomes `(?![\s\S])` in JavaScript. `contains` is case-insensitive.
- `bottom_non_empty_lines(N)` starts at the Nth non-blank line from the bottom and keeps the blank lines below it. Every rule is evaluated; the highest priority wins and the earlier rule wins a tie.
- No matching rule for a known agent means plain `idle`; `skip_state_update` keeps the previous state; `working → plain idle` is held from the first sighting until 3 further sightings at least 100 ms apart, or 700 ms; the agent counts as gone after 6 consecutive misses; nothing is classified during the first 3 s of a new agent; the OSC title and progress are cleared when an agent is replaced or exits.
- The agent is found in the whole foreground process group, unwrapping `node`, `bun`, `python` and shells to their script argument (Herdr `normalized_process_name`), so `node /path/claude` and wrapper scripts are recognized.
- Antigravity clips its folder-trust dialog to the pane height; in a 12-row pane the options and footer are not drawn. Herdr's rule needs all three phrases, so a second rule (`trust_prompt_clipped`) needs "Accessing workspace:" and the question in the bottom 8 non-blank lines. Matching any phrase anywhere on screen blocked the agent whenever its transcript quoted the dialog.
- `pane prompt` accepts only an `idle` agent (`blocked`, `working` and `unknown` are refused with codes `agent_blocked`, `agent_busy`, `agent_not_ready`). Herdr also accepts `working`, but a working agent can open a permission dialog during the 300 ms before Enter, and that Enter would accept it; an idle agent does not open dialogs on its own. `--wait` follows Herdr: the prompt must show `working` or `blocked` within 5 s, then the call returns at `idle` or `blocked` from that point on, so a stale `idle` from before the prompt never ends the wait.
- The state is not re-checked between typing and Enter (Herdr does not either): the typed text is part of the screen, and a prompt that quotes a dialog ("Do you want to proceed? … Esc to cancel") makes Claude's rules read `blocked` while it sits in the input box.

## Editor focus — spike 03

- `createTerminal` focuses the new terminal editor again once its process starts, even with `preserveFocus: true`; with a slower process (the relay) this lands after the caller was refocused.
- `Terminal.show()` does nothing when the terminal service already considers that terminal active while another editor group holds focus. `workbench.action.terminal.focus` has the same limitation.
- Reliable focus: cycle `workbench.action.focusNextGroup` until the active group holds the pane, then `show()` to select the tab, and require focus to hold for 400 ms.
- Focus, group and rename commands act on whatever is active, so concurrent requests are serialized in one queue; two concurrent splits from different anchors then land in the right places.
- Tab lookups must filter `tab.input instanceof TabInputTerminal`: an editor file named `p1` otherwise matches pane `p1`. Terminals in the panel have no tab: `pane list` reports them as `location: "panel"` and they cannot anchor a split.

## Uniformity — spike 03 round 1

Only terminals started through the relay are captured. Terminals of other profiles answer `read`, `prompt` and `wait` with code `uncaptured` at once. The extension offers, once and with an explicit confirmation, to set `terminal.integrated.defaultProfile.<platform>` to `vsc-shell` (the contributed profile's title).

## Live tab labels — spike 04 (VS Code 1.150.0, Linux)

Goal: tab label `id · title · place` updated while the user works in another terminal, without moving focus.

- VS Code computes the tab title as `shellLaunchConfig.titleTemplate ?? terminal.integrated.tabs.title` (default `${process}`; agent CLI shell types use `${sequence}`). `titleTemplate` from `window.createTerminal` or a `TerminalProfileProvider` is dropped unless the proposed API `terminalTitle` is enabled, which Marketplace extensions cannot use. `workbench.action.terminal.renameWithArg` renames the focused terminal only.
- **Adopted: the relay sets its own process title.** On Linux the pty host polls the foreground process of each terminal every 200 ms (node-pty `process`, argv[0] from `/proc/<pid>/cmdline`), and `${process}` shows it. The relay is that foreground process, so `process.title = label` changes the tab label and `Terminal.name` without focus, commands or settings. Measured: 100–200 ms from the inner title to the new label; active terminal, active tab and active group unchanged.
- VS Code keeps only the first word of the process title, so the relay writes spaces as U+00A0 (no-break space); `Terminal.name` must be normalized back before matching.
- Node limits `process.title` to the length of the original argv (about 95 bytes for `code <relay path>`); longer labels are cut. The relay can reserve room with a padding argument.
- The relay strips the inner OSC 0/1/2 titles and uses them as the title part; the place part comes from `/proc/<shell pid>/cwd`. With the user's `.bashrc` and with `/etc/skel/.bashrc` the shell sets the title to `user@host:path` at every prompt, so the title part needs the cleaning of the user's Herdr `title.js` mod.
- A manual rename wins: after `renameWithArg` the label stays while the relay keeps changing its process title.
- Reload: relay terminals created with `createTerminal` reconnect with the same process, keep the label and keep updating. **Terminals created by a contributed profile (`TerminalProfileProvider`) are not persistent**: on reload the pty host log shows `Persistent process reconnection "3" failed Could not find pty 3` and VS Code opens a plain default shell in its place. A profile defined in `terminal.integrated.profiles.<os>` (`path` = VS Code's Electron, `args` = relay, `env.ELECTRON_RUN_AS_NODE=1`) is persistent and passes the same checks; the consent command should write this profile, and make it the default, instead of pointing at the contributed one.
- Harness: `code --wait` returns when the window reloads, so the runner waits for the after-reload result before closing the instance; scenarios must not run inside `activate`, because VS Code resolves a contributed profile only after activation finishes; test settings disable workspace trust (`security.workspace.trust.enabled: false`) so each fresh folder does not open the trust dialog.
- Checks: 14/14 on the `user` and `clean` profiles (labels on open for `createTerminal`, split and profile terminals; background title and cwd updates; focus unchanged; manual rename; label and live updates after reload).

## Product increment 1 findings (VS Code 1.150.0, Linux)

- `@vscode/test-electron` cannot test a window reload: in extension-tests mode VS Code closes when the extension host exits, and a reload restarts it (`Extension host ... exited`, run fails with code 1). The e2e harness launches VS Code directly with a second development extension (the driver) that runs the scenarios and writes `results.json`; a marker file carries results across the reload. `workbench.action.reloadWindow` cancels its own command promise, so nothing may await it. Test windows use `--disable-workspace-trust --skip-welcome --skip-release-notes --disable-updates` and `chat.disableAIFeatures: true` so no trust or sign-in dialog opens.
- Terminals that never received input are relaunched on reload when an extension contributes environment variables (`terminal.integrated.environmentChangesRelaunch`, default on): the pty host log shows `Could not find pty N`, the old relay is gone and a new process starts. Panes in use keep their process and their id. A relaunched pane gets a new id; its old id is not reused.
- `onDidCloseTerminal` fires for every terminal when the window reloads; `exitStatus.reason === TerminalExitReason.Shutdown` tells it apart from a real close, so pane ids are not released on reload.
- VS Code refreshes terminal profiles at most every 2 s (`@throttle(2000)` on `refreshAvailableProfiles`); a terminal opened right after writing the profile settings still starts with the previous default.
- npm 11 asks for `allowScripts` before running node-pty's `node-gyp rebuild`; the N-API build loads under VS Code's Electron.

## Product increment 2 findings (VS Code 1.150.0, Linux)

- `createTerminal` with an explicit `viewColumn` (the group's own `TabGroup.viewColumn`) adds the tab to that group even when `workbench.editor.autoLockGroups` has locked it, and the group stays locked: a probe opened at `ViewColumn.Active` from that group still lands in another group. The unlock → create → lock sequence of spike 01 is only needed for `ViewColumn.Active`, so `pane new` does not touch lock state, which the API cannot read.
- `workbench.action.closeAllGroups` leaves one empty group that keeps the lock of an earlier split; a terminal opened at `ViewColumn.Active` then skips it and creates a second group. Tests unlock that group after resetting the editor area.
- Splits keep the spike 03 mechanism unchanged on the product relay: focus the anchor's group, `workbench.action.newGroup{Left,Right,Above,Below}`, `createTerminal` at `ViewColumn.Active` with `preserveFocus`, then wait until the relay has attached and the tab shows the pane id before sending `--command` and moving focus back to the caller.
- The caller is found from the CLI's ancestor process ids (`/proc/<pid>/stat`): a relay terminal's process is the relay, which is an ancestor of the shell that runs `vshell`. The new pane's working directory is read from `/proc/<pid>/cwd` of the anchor's inner shell, whose pid the relay reports when it attaches.
- When the keyboard focus is in the panel, the editor group's active tab can already be the anchor's tab, so "active tab label equals the anchor" is not enough to treat the anchor as focused. Running `newGroup*` in that state leaves the window where no `terminal.show()`, `workbench.action.terminal.focus` or `workbench.action.focusPanel` brings a panel terminal back as `activeTerminal`. Requiring both the active tab label and `window.activeTerminal` to match the anchor moves the keyboard focus into the editor first, and the panel caller then gets the focus back.
- A group locked by `autoLockGroups` stays open when its last tab closes. A failed split closes its new group with `tabGroups.close(group)` once the disposed terminal has left it.


## Product increment 3 findings (VS Code 1.150.0, `@xterm/headless` 6.0.0, Linux)

- The relay keeps its own `@xterm/headless` screen of the shell output and attaches with `@xterm/addon-serialize`'s `serialize({ scrollback })`, which carries text, colors and modes such as application cursor keys. The extension rebuilds the screen from that snapshot and then applies streamed `host.output` and `host.resize` notifications. An empty `write('', callback)` marks the point where everything written before it is parsed, so the snapshot is taken there and later output is queued until the attach line is sent.
- xterm.js does not reflow the line holding the cursor when the terminal widens (`reflowCursorLine` is `false` by default), so a wrapped row can end in cells nothing was written to. Unwritten cells read as empty with width 1, while the second half of a wide character has width 0; trimming only unwritten cells joins wrapped rows without losing a space written at the wrap. The emulator keeps xterm.js defaults so its screen matches the terminal VS Code shows.
- After a window reload a persistent relay keeps its process title, so its tab shows the pane id at once, but it attaches again only on its next one-second retry. `read` and `send-keys` wait up to 3 s for that attach before treating the pane as having no screen.
- Notifications from the relay get no reply, as in JSON-RPC 2.0; a connection that is not the owner of a screen has its notifications ignored. A relay with more than 8 MiB unsent closes its connection and attaches again with a fresh snapshot, so a stalled extension cannot make it buffer without end.
- Loading `@xterm/headless` and the serialize addon adds about 35 ms to the relay's start.

## Product increment 4 findings (claude 2.1.332, agy 1.5.30, Herdr fc0f99a, Linux)

- The manifests are Herdr's `claude.toml` and `antigravity.toml` as typed data (plus `trust_prompt_clipped` for agy); a region name the engine does not know fails the build, and a pattern JavaScript cannot compile fails at load. Rust's `\d` is Unicode, so it becomes `\p{Nd}`; Rust's Unicode `\b` has no JavaScript equivalent, and the manifests use it only after ASCII words.
- Herdr does not classify the visible rows. Its detection text (`ghostty_recent_read_range`) is as many rows as the screen has, ending at the last written row or the cursor row, whichever is lower, with trailing blank rows dropped and a final line break; regions are substrings that keep their line breaks. A short program output is therefore read together with the rows above it.
- Herdr does not restore the OSC title and progress used for detection after a handoff (`handoff_seed_does_not_restore_agent_detection_evidence`), so a reloaded window starts without them and reads the state from the screen rules until the agent sets its title again.
- Node 24 names its main thread `MainThread`, so `/proc/<pid>/stat` names `node /usr/bin/claude` (an npm install run through its shebang) `MainThread`, and Herdr's rule, which unwraps a runtime only when the command name is the runtime, misses it; vsc-shell also recognizes the runtime from `argv[0]`. The native claude and agy binaries have the command names `claude` and `agy`.
- The terminal's foreground process group may be the shell's own group when the agent replaced the shell (`exec claude`); Herdr identifies the agent there too.
- The presence check before Enter probes the foreground job at that moment: the published agent survives six misses (about 600 ms), and an Enter sent to the shell after the agent exited would run the pasted prompt as a command.
- Claude Code's folder-trust dialog ("Quick safety check ... Enter to confirm · Esc to cancel", default "No, exit") reads `blocked` through `live_blocked_form`, so `pane prompt` refuses it; Esc closes it and claude exits without trusting the folder. A folder under a trusted folder (for example the home) is trusted without the dialog, and claude records every folder it starts in under `projects` of `~/.claude.json`.
- `claude --setting-sources project,local --strict-mcp-config` runs without the user's settings, hooks, plugins and MCP servers while keeping its sign-in; `--bare` cannot be used with a subscription because it reads no OAuth credentials.
- agy draws on the alternate screen. Leaving its trust dialog with ctrl+c, it returns to the normal screen (the shell's earlier output) and stays the foreground job a moment longer (170 ms outside VS Code, longer in the e2e window), so its manifest read that screen as plain idle. Detection keeps the published state while a full-screen agent is back on the normal screen, as it does while the agent is missing from the foreground (Herdr skips a job in the background).

