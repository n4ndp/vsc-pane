import { ProtocolFailure } from '../domain/protocol';
import { createScreen, type Screen, type ScreenSize, type ScreenState } from '../emulator/screen';

export interface ScreenRegistry {
  attach(owner: object, hostPid: number, state: ScreenState | undefined): void;
  write(owner: object, data: string): void;
  resize(owner: object, size: ScreenSize): void;
  release(owner: object): void;
  screenOf(hostPid: number): Screen | undefined;
  capturedHosts(): number[];
  forget(hostPid: number): void;
}

interface HostEntry {
  owner: object | undefined;
  readonly screen: Screen | undefined;
}

// The first live connection of a relay owns its screen, so another process cannot write into a pane it does not run.
export function createScreenRegistry(): ScreenRegistry {
  const entries = new Map<number, HostEntry>();
  const hostOfOwner = new Map<object, number>();
  const ownedEntry = (owner: object): HostEntry | undefined => {
    const hostPid = hostOfOwner.get(owner);
    const entry = hostPid === undefined ? undefined : entries.get(hostPid);
    return entry?.owner === owner ? entry : undefined;
  };
  const release = (owner: object): void => {
    const entry = ownedEntry(owner);
    if (entry !== undefined) entry.owner = undefined;
    hostOfOwner.delete(owner);
  };
  return {
    attach(owner, hostPid, state) {
      const current = entries.get(hostPid);
      if (current?.owner !== undefined && current.owner !== owner) throw new ProtocolFailure({ code: 'attach_conflict', message: `host ${String(hostPid)} is already attached` });
      release(owner);
      current?.screen?.dispose();
      entries.set(hostPid, { owner, screen: state === undefined ? undefined : createScreen(state) });
      hostOfOwner.set(owner, hostPid);
    },
    write: (owner, data) => {
      ownedEntry(owner)?.screen?.write(data);
    },
    resize: (owner, size) => {
      ownedEntry(owner)?.screen?.resize(size);
    },
    release,
    screenOf: (hostPid) => entries.get(hostPid)?.screen,
    capturedHosts: () => [...entries].flatMap(([hostPid, entry]) => (entry.screen === undefined ? [] : [hostPid])),
    forget(hostPid) {
      entries.get(hostPid)?.screen?.dispose();
      entries.delete(hostPid);
    },
  };
}
