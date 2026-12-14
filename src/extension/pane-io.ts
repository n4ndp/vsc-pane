import { encodeKeys } from '../domain/keys';
import { ProtocolFailure, type ReadRequest, type SendKeysRequest, type SendTextRequest } from '../domain/protocol';
import type { Screen } from '../emulator/screen';
import type { PaneRegistry } from './panes';
import type { ScreenRegistry } from './screens';
import { resolvePane } from './targets';

export interface PaneIo {
  read(request: ReadRequest): Promise<{ id: number; text: string }>;
  sendText(request: SendTextRequest): Promise<{ id: number }>;
  sendKeys(request: SendKeysRequest): Promise<{ id: number }>;
}

export interface PaneIoOptions {
  readonly panes: PaneRegistry;
  readonly screens: ScreenRegistry;
  readonly reattachMs: number;
}

// Reading and typing leave focus and layout alone, so they do not wait behind the UI queue of the workbench.
export function createPaneIo({ panes, screens, reattachMs }: PaneIoOptions): PaneIo {
  // After a window reload a relay keeps its id but attaches again only on its next retry, so its screen may be on the way.
  async function screenOf(processId: number): Promise<Screen | undefined> {
    if (screens.screenOf(processId) === undefined && panes.identityOf(processId)?.captured === true) await panes.waitForHost(processId, reattachMs);
    return screens.screenOf(processId);
  }

  async function read(request: ReadRequest): Promise<{ id: number; text: string }> {
    const target = await resolvePane(panes, request);
    const screen = await screenOf(target.processId);
    if (screen === undefined) throw new ProtocolFailure({ code: 'uncaptured', message: `pane ${String(target.id)} has no captured screen; only panes started with the vsc-shell profile have one` });
    const lines = await screen.whenParsed(() => (request.source === 'visible' ? screen.visibleLines() : screen.recentLines(request.lines)));
    return { id: target.id, text: lines.join('\n') };
  }

  async function sendText(request: SendTextRequest): Promise<{ id: number }> {
    const target = await resolvePane(panes, request);
    target.terminal.sendText(request.text, false);
    return { id: target.id };
  }

  // A pane without a screen gets the cursor keys of normal mode, which a shell prompt expects.
  async function sendKeys(request: SendKeysRequest): Promise<{ id: number }> {
    const target = await resolvePane(panes, request);
    const screen = await screenOf(target.processId);
    const applicationCursorKeys = (await screen?.whenParsed(() => screen.applicationCursorKeys())) ?? false;
    target.terminal.sendText(encodeKeys(request.keys, { applicationCursorKeys }), false);
    return { id: target.id };
  }

  return { read, sendText, sendKeys };
}
