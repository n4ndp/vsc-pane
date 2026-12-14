import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import { encodeError, maxLineLength } from '../domain/protocol';

export interface LineConnection {
  reply(text: string): void;
}

export interface LineHandlers {
  readonly onLine: (line: string) => void;
  readonly onClose: () => void;
}

// Each connection gets its own handlers, so a relay's later lines are tied to the attach it sent first.
export type ConnectionHandler = (connection: LineConnection) => LineHandlers;

export class SocketInUseError extends Error {
  constructor(readonly socketPath: string) {
    super(`another process is serving ${socketPath}`);
  }
}

// Only the user may reach the socket: its directory is private, like ssh-agent's, and must not be a link elsewhere.
export function privateDirectory(directory: string): string {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stats = lstatSync(directory);
  if (!stats.isDirectory() || stats.uid !== process.getuid?.()) throw new Error(`${directory} is not a private directory owned by you`);
  chmodSync(directory, 0o700);
  return directory;
}

function isServed(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection(socketPath);
    probe.on('connect', () => {
      probe.end();
      resolve(true);
    });
    probe.on('error', () => {
      resolve(false);
    });
  });
}

function serveConnection(socket: Socket, onConnection: ConnectionHandler): void {
  let buffered = '';
  const reply = (text: string): void => {
    if (socket.writable) socket.write(text);
  };
  const { onLine, onClose } = onConnection({ reply });
  socket.setEncoding('utf8');
  socket.on('error', () => undefined);
  socket.on('close', onClose);
  socket.on('data', (data: string) => {
    const lines = (buffered + data).split('\n');
    buffered = lines.pop() ?? '';
    if (buffered.length > maxLineLength) {
      reply(encodeError({ code: 'bad_request', message: 'request line is too long' }));
      socket.destroy();
      return;
    }
    lines.filter((line) => line.trim() !== '').forEach((line) => {
      onLine(line);
    });
  });
}

// A socket file that still answers belongs to another window; only a dead one is replaced.
export async function listenOnLines(socketPath: string, onConnection: ConnectionHandler): Promise<Server> {
  privateDirectory(dirname(socketPath));
  if (await isServed(socketPath)) throw new SocketInUseError(socketPath);
  rmSync(socketPath, { force: true });
  const server = createServer((socket) => {
    serveConnection(socket, onConnection);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      server.on('error', () => undefined);
      resolve(server);
    });
  });
}
