import { isKnownKey, unknownKeyMessage } from './keys';

export type ErrorCode =
  | 'bad_request'
  | 'unknown_method'
  | 'internal_error'
  | 'unknown_caller'
  | 'unknown_pane'
  | 'anchor_in_panel'
  | 'anchor_not_found'
  | 'attach_conflict'
  | 'uncaptured'
  | 'timeout'
  | 'agent_exited'
  | 'pane_closed'
  | 'cancelled'
  | 'agent_not_ready'
  | 'agent_blocked'
  | 'agent_busy'
  | 'agent_prompt_stalled';

export interface ProtocolError {
  readonly code: ErrorCode;
  readonly message: string;
}

export const directions = ['left', 'right', 'up', 'down'] as const;

export type Direction = (typeof directions)[number];

export const readSources = ['recent', 'visible'] as const;

export const waitStates = ['idle', 'working', 'blocked'] as const;

export type WaitState = (typeof waitStates)[number];

// setTimeout fires at once for longer delays.
export const maxTimeoutMs = 2 ** 31 - 1;

export interface PaneAddress {
  readonly ancestorPids: readonly number[];
  readonly pane: number | undefined;
}

export interface PaneTarget extends PaneAddress {
  readonly command: string | undefined;
}

export type ReadSource = { readonly source: 'recent'; readonly lines: number } | { readonly source: 'visible' };

export type ReadRequest = { readonly method: 'pane.read' } & PaneAddress & ReadSource;

export type SendTextRequest = { readonly method: 'pane.send-text'; readonly text: string } & PaneAddress;

export type SendKeysRequest = { readonly method: 'pane.send-keys'; readonly keys: readonly string[] } & PaneAddress;

export type StateRequest = { readonly method: 'pane.state' } & PaneAddress;

export interface WaitCondition {
  readonly until: readonly WaitState[];
  readonly timeoutMs: number | undefined;
}

export type WaitRequest = { readonly method: 'pane.wait' } & PaneAddress & WaitCondition;

export type PromptRequest = { readonly method: 'pane.prompt'; readonly text: string; readonly wait: WaitCondition | undefined } & PaneAddress;

export type SplitRequest = { readonly method: 'pane.split'; readonly direction: Direction } & PaneTarget;

export type NewTabRequest = { readonly method: 'pane.new' } & PaneTarget;

export type FocusRequest = { readonly method: 'pane.focus' } & PaneAddress;

export interface HostScreen {
  readonly columns: number;
  readonly rows: number;
  readonly snapshot: string;
}

export interface HostAttach {
  readonly method: 'host.attach';
  readonly hostPid: number;
  readonly shellPid: number | undefined;
  readonly screen: HostScreen | undefined;
}

// Notifications stream from a relay after it attaches; as in JSON-RPC, the extension never replies to them.
export type HostNotification = { readonly method: 'host.output'; readonly data: string } | { readonly method: 'host.resize'; readonly columns: number; readonly rows: number };

export type Request =
  | HostAttach
  | HostNotification
  | { readonly method: 'pane.list' }
  | SplitRequest
  | NewTabRequest
  | ReadRequest
  | SendTextRequest
  | SendKeysRequest
  | StateRequest
  | WaitRequest
  | PromptRequest
  | FocusRequest;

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

function requiredString(message: Message, field: string): string {
  const value = message[field];
  if (typeof value !== 'string') throw badRequest(`${field} must be a string`);
  return value;
}

// Relays started before screens were mirrored attach without one.
function hostScreen(message: Message): HostScreen | undefined {
  if (message['snapshot'] === undefined) return undefined;
  return { columns: positiveInteger(message, 'columns'), rows: positiveInteger(message, 'rows'), snapshot: requiredString(message, 'snapshot') };
}

function hostAttach(message: Message): HostAttach {
  return { method: 'host.attach', hostPid: positiveInteger(message, 'hostPid'), shellPid: optionalPositiveInteger(message, 'shellPid'), screen: hostScreen(message) };
}

function paneAddress(message: Message): PaneAddress {
  const ancestorPids = message['ancestorPids'];
  if (!Array.isArray(ancestorPids) || !ancestorPids.every(isPositiveInteger)) throw badRequest('ancestorPids must be a list of positive integers');
  return { ancestorPids, pane: optionalPositiveInteger(message, 'pane') };
}

const paneTarget = (message: Message): PaneTarget => ({ ...paneAddress(message), command: optionalString(message, 'command') });

function nonEmptyText(message: Message): string {
  const text = message['text'];
  if (typeof text !== 'string' || text === '') throw badRequest('text must be a non-empty string');
  return text;
}

function keyList(message: Message): readonly string[] {
  const keys = message['keys'];
  if (!Array.isArray(keys) || keys.length === 0 || !keys.every((key) => typeof key === 'string')) throw badRequest('keys must be a non-empty list of key names');
  const unknown = keys.find((key) => !isKnownKey(key));
  if (unknown !== undefined) throw badRequest(unknownKeyMessage(unknown));
  return keys;
}

function readSource(message: Message): ReadSource {
  const source = message['source'];
  if (source === 'recent') return { source, lines: positiveInteger(message, 'lines') };
  if (source !== 'visible') throw badRequest(`source must be one of ${readSources.join(', ')}`);
  if (message['lines'] !== undefined) throw badRequest('lines applies to source recent only');
  return { source };
}

export const isWaitState = (value: unknown): value is WaitState => waitStates.some((state) => state === value);

function waitCondition(message: Message): WaitCondition {
  const until = message['until'];
  if (!Array.isArray(until) || until.length === 0 || !until.every(isWaitState)) throw badRequest(`until must be a non-empty list of ${waitStates.join(', ')}`);
  const timeoutMs = optionalPositiveInteger(message, 'timeoutMs');
  if (timeoutMs !== undefined && timeoutMs > maxTimeoutMs) throw badRequest(`timeoutMs must be at most ${String(maxTimeoutMs)}`);
  return { until, timeoutMs };
}

function promptWait(message: Message): WaitCondition | undefined {
  const wait = message['wait'];
  if (wait === undefined) return undefined;
  if (!isRecord(wait)) throw badRequest('wait must be an object with until and timeoutMs');
  return waitCondition(wait);
}

function splitRequest(message: Message): SplitRequest {
  const direction = message['direction'];
  if (!isDirection(direction)) throw badRequest(`direction must be one of ${directions.join(', ')}`);
  return { method: 'pane.split', direction, ...paneTarget(message) };
}

const readers: Readonly<Record<string, (message: Message) => Request>> = {
  'host.attach': hostAttach,
  'host.output': (message) => ({ method: 'host.output', data: requiredString(message, 'data') }),
  'host.resize': (message) => ({ method: 'host.resize', columns: positiveInteger(message, 'columns'), rows: positiveInteger(message, 'rows') }),
  'pane.list': () => ({ method: 'pane.list' }),
  'pane.split': splitRequest,
  'pane.new': (message) => ({ method: 'pane.new', ...paneTarget(message) }),
  'pane.read': (message) => ({ method: 'pane.read', ...paneAddress(message), ...readSource(message) }),
  'pane.send-text': (message) => ({ method: 'pane.send-text', ...paneAddress(message), text: nonEmptyText(message) }),
  'pane.send-keys': (message) => ({ method: 'pane.send-keys', ...paneAddress(message), keys: keyList(message) }),
  'pane.state': (message) => ({ method: 'pane.state', ...paneAddress(message) }),
  'pane.wait': (message) => ({ method: 'pane.wait', ...paneAddress(message), ...waitCondition(message) }),
  'pane.prompt': (message) => ({ method: 'pane.prompt', ...paneAddress(message), text: nonEmptyText(message), wait: promptWait(message) }),
  'pane.focus': (message) => ({ method: 'pane.focus', ...paneAddress(message), pane: positiveInteger(message, 'pane') }),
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

export const isNotification = (request: Request): request is HostNotification => request.method === 'host.output' || request.method === 'host.resize';

// The longest line either side accepts; a relay's attach snapshot must fit in it.
export const maxLineLength = 1024 * 1024;

export const encodeResult = (result: unknown): string => `${JSON.stringify({ result })}\n`;

export const encodeError = (error: ProtocolError): string => `${JSON.stringify({ error })}\n`;
