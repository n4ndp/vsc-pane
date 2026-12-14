export type ErrorCode = 'bad_request' | 'unknown_method' | 'internal_error';

export interface ProtocolError {
  readonly code: ErrorCode;
  readonly message: string;
}

export type Request = { readonly method: 'host.attach'; readonly hostPid: number } | { readonly method: 'pane.list' };

export type ParsedRequest = Request | { readonly error: ProtocolError };

const invalidJson = Symbol('invalid JSON');

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return invalidJson;
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const failure = (code: ErrorCode, message: string): ParsedRequest => ({ error: { code, message } });

function parseHostAttach(message: Readonly<Record<string, unknown>>): ParsedRequest {
  const hostPid = message['hostPid'];
  if (typeof hostPid !== 'number' || !Number.isSafeInteger(hostPid) || hostPid <= 0) return failure('bad_request', 'hostPid must be a positive integer');
  return { method: 'host.attach', hostPid };
}

export function parseRequest(line: string): ParsedRequest {
  const message = parseJson(line);
  if (message === invalidJson) return failure('bad_request', 'request is not valid JSON');
  if (!isRecord(message)) return failure('bad_request', 'request must be a JSON object');
  const method = message['method'];
  if (method === 'host.attach') return parseHostAttach(message);
  if (method === 'pane.list') return { method: 'pane.list' };
  return failure('unknown_method', `unknown method ${JSON.stringify(method)}`);
}

export const encodeResult = (result: unknown): string => `${JSON.stringify({ result })}\n`;

export const encodeError = (error: ProtocolError): string => `${JSON.stringify({ error })}\n`;
