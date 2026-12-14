export type ErrorCode = 'bad_request' | 'unknown_method' | 'internal_error' | 'unknown_caller' | 'unknown_pane' | 'anchor_in_panel' | 'anchor_not_found' | 'timeout';

export interface ProtocolError {
  readonly code: ErrorCode;
  readonly message: string;
}

export const directions = ['left', 'right', 'up', 'down'] as const;

export type Direction = (typeof directions)[number];

export interface PaneTarget {
  readonly ancestorPids: readonly number[];
  readonly pane: number | undefined;
  readonly command: string | undefined;
}

export type SplitRequest = { readonly method: 'pane.split'; readonly direction: Direction } & PaneTarget;

export type NewTabRequest = { readonly method: 'pane.new' } & PaneTarget;

export type Request =
  | { readonly method: 'host.attach'; readonly hostPid: number; readonly shellPid: number | undefined }
  | { readonly method: 'pane.list' }
  | SplitRequest
  | NewTabRequest;

export type ParsedRequest = Request | { readonly error: ProtocolError };

type Message = Readonly<Record<string, unknown>>;

const invalidJson = Symbol('invalid JSON');

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return invalidJson;
  }
}

export class ProtocolFailure extends Error {
  constructor(readonly error: ProtocolError) {
    super(error.message);
  }
}

const isRecord = (value: unknown): value is Message => typeof value === 'object' && value !== null && !Array.isArray(value);
const failure = (code: ErrorCode, message: string): ParsedRequest => ({ error: { code, message } });
const badRequest = (message: string): ProtocolFailure => new ProtocolFailure({ code: 'bad_request', message });

export const isPositiveInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
export const isDirection = (value: unknown): value is Direction => directions.some((direction) => direction === value);

function positiveInteger(message: Message, field: string): number {
  const value = message[field];
  if (!isPositiveInteger(value)) throw badRequest(`${field} must be a positive integer`);
  return value;
}

const optionalPositiveInteger = (message: Message, field: string): number | undefined => (message[field] === undefined ? undefined : positiveInteger(message, field));

function optionalString(message: Message, field: string): string | undefined {
  const value = message[field];
  if (value !== undefined && typeof value !== 'string') throw badRequest(`${field} must be a string`);
  return value;
}

function paneTarget(message: Message): PaneTarget {
  const ancestorPids = message['ancestorPids'];
  if (!Array.isArray(ancestorPids) || !ancestorPids.every(isPositiveInteger)) throw badRequest('ancestorPids must be a list of positive integers');
  return { ancestorPids, pane: optionalPositiveInteger(message, 'pane'), command: optionalString(message, 'command') };
}

function splitRequest(message: Message): SplitRequest {
  const direction = message['direction'];
  if (!isDirection(direction)) throw badRequest(`direction must be one of ${directions.join(', ')}`);
  return { method: 'pane.split', direction, ...paneTarget(message) };
}

const readers: Readonly<Record<string, (message: Message) => Request>> = {
  'host.attach': (message) => ({ method: 'host.attach', hostPid: positiveInteger(message, 'hostPid'), shellPid: optionalPositiveInteger(message, 'shellPid') }),
  'pane.list': () => ({ method: 'pane.list' }),
  'pane.split': splitRequest,
  'pane.new': (message) => ({ method: 'pane.new', ...paneTarget(message) }),
};

function readRequest(message: Message): ParsedRequest {
  const method = message['method'];
  const reader = typeof method === 'string' && Object.hasOwn(readers, method) ? readers[method] : undefined;
  if (reader === undefined) return failure('unknown_method', `unknown method ${JSON.stringify(method)}`);
  try {
    return reader(message);
  } catch (error) {
    if (error instanceof ProtocolFailure) return { error: error.error };
    throw error;
  }
}

export function parseRequest(line: string): ParsedRequest {
  const message = parseJson(line);
  if (message === invalidJson) return failure('bad_request', 'request is not valid JSON');
  if (!isRecord(message)) return failure('bad_request', 'request must be a JSON object');
  return readRequest(message);
}

export const encodeResult = (result: unknown): string => `${JSON.stringify({ result })}\n`;

export const encodeError = (error: ProtocolError): string => `${JSON.stringify({ error })}\n`;
