import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname } from 'node:path';
import { encodeError } from '../domain/protocol';

export type LineHandler = (line: string, reply: (text: string) => void) => void;

const maxLineLength = 1024 * 1024;

function serveConnection(socket: Socket, onLine: LineHandler): void {
  let buffered = '';
  const reply = (text: string): void => {
    if (socket.writable) socket.write(text);
  };
  socket.setEncoding('utf8');
  socket.on('error', () => undefined);
  socket.on('data', (data: string) => {
    const lines = (buffered + data).split('\n');
    buffered = lines.pop() ?? '';
    if (buffered.length > maxLineLength) {
      reply(encodeError({ code: 'bad_request', message: 'request line is too long' }));
      socket.destroy();
      return;
    }
    lines.filter((line) => line.trim() !== '').forEach((line) => {
      onLine(line, reply);
    });
  });
}

// Only the user may reach the socket: its directory is private, like ssh-agent's.
export function listenOnLines(socketPath: string, onLine: LineHandler): Promise<Server> {
  const directory = dirname(socketPath);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  rmSync(socketPath, { force: true });
  const server = createServer((socket) => {
    serveConnection(socket, onLine);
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
