export const agentStates = ['idle', 'working', 'blocked', 'unknown'] as const;

export type AgentState = (typeof agentStates)[number];

type CountedRegion = `bottom_lines(${number})` | `bottom_non_empty_lines(${number})` | `top_non_empty_lines(${number})`;

export type Region = 'whole_recent' | 'prompt_box_body' | 'above_prompt_box' | 'last_non_empty_above_prompt_box' | 'after_last_horizontal_rule' | 'osc_title' | 'osc_progress' | CountedRegion;

// Field names follow Herdr's manifest format so its manifests translate without renaming.
export interface ManifestGate {
  readonly contains?: readonly string[];
  readonly regex?: readonly string[];
  readonly line_regex?: readonly string[];
  readonly all?: readonly ManifestGate[];
  readonly any?: readonly ManifestGate[];
  readonly not?: readonly ManifestGate[];
}

export interface ManifestRule extends ManifestGate {
  readonly id: string;
  readonly state?: AgentState;
  readonly priority?: number;
  readonly region?: Region;
  readonly visible_idle?: boolean;
  readonly visible_blocker?: boolean;
  readonly visible_working?: boolean;
  readonly skip_state_update?: boolean;
}

export interface AgentManifest {
  readonly id: string;
  readonly version: string;
  readonly min_engine_version: number;
  readonly updated_at: string;
  readonly aliases: readonly string[];
  readonly rules: readonly ManifestRule[];
}

export interface DetectionInput {
  readonly screen: string;
  readonly title: string;
  readonly progress: string;
}

export interface Classification {
  readonly state: AgentState;
  readonly rule: string;
  readonly visibleIdle: boolean;
  readonly visibleBlocker: boolean;
  readonly skipStateUpdate: boolean;
}

interface CompiledGate {
  readonly contains: readonly string[];
  readonly regex: readonly RegExp[];
  readonly lineRegex: readonly RegExp[];
  readonly all: readonly CompiledGate[];
  readonly any: readonly CompiledGate[];
  readonly not: readonly CompiledGate[];
}

interface CompiledRule {
  readonly id: string;
  readonly state: AgentState;
  readonly priority: number;
  readonly region: (input: DetectionInput) => string;
  readonly visibleIdle: boolean;
  readonly visibleBlocker: boolean;
  readonly skipStateUpdate: boolean;
  readonly gate: CompiledGate;
}

export interface CompiledManifest {
  readonly id: string;
  readonly names: readonly string[];
  readonly rules: readonly CompiledRule[];
}

export const fallbackIdleRule = 'default_known_agent_idle';

const leadingFlags = /^\(\?([im]+)\)/;
const rustEscapes: Readonly<Record<string, string>> = { z: '(?![\\s\\S])', d: '\\p{Nd}' };

// Herdr's patterns use Rust regex syntax; only these escapes differ from JavaScript's Unicode mode. Escapes are read
// in pairs, so an escaped backslash followed by a letter stays literal.
export function compileRustRegex(pattern: string): RegExp {
  const flags = leadingFlags.exec(pattern);
  const body = pattern.slice(flags?.[0].length ?? 0).replace(/\\(?:x\{([0-9A-Fa-f]+)\}|(.))/gsu, (escape, hex: string | undefined, character: string | undefined) => {
    if (hex !== undefined) return `\\u{${hex}}`;
    return character !== undefined && Object.hasOwn(rustEscapes, character) ? (rustEscapes[character] ?? escape) : escape;
  });
  return new RegExp(body, `u${flags?.[1] ?? ''}`);
}

// Rust's str::lines: a final line ending does not start another line.
function linesOf(content: string): string[] {
  if (content === '') return [];
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

const isBlank = (line: string): boolean => line.trim() === '';

function lineStartOffset(content: string, lines: readonly string[], index: number): number {
  const offset = lines.slice(0, index).reduce((total, line) => total + line.length + 1, 0);
  return Math.min(offset, content.length);
}

const sliceFromLine = (content: string, lines: readonly string[], index: number): string => content.slice(lineStartOffset(content, lines, index));

const nonBlankIndexes = (lines: readonly string[]): number[] => lines.flatMap((line, index) => (isBlank(line) ? [] : [index]));

function isHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  const ruleLength = /^─*/.exec(trimmed)?.[0].length ?? 0;
  if (ruleLength === 0) return false;
  return trimmed.slice(ruleLength).trimStart() === '' || ruleLength >= 3;
}

function bottomLines(content: string, count: number): string {
  const lines = linesOf(content);
  return sliceFromLine(content, lines, Math.max(0, lines.length - count));
}

function bottomNonEmptyLines(content: string, count: number): string {
  const lines = linesOf(content);
  const start = nonBlankIndexes(lines).slice(-count).at(0);
  return start === undefined ? '' : sliceFromLine(content, lines, start);
}

function topNonEmptyLines(content: string, count: number): string {
  const lines = linesOf(content);
  const end = nonBlankIndexes(lines).slice(0, count).at(-1);
  return end === undefined ? '' : content.slice(0, lineStartOffset(content, lines, end + 1));
}

function promptBoxTop(lines: readonly string[]): number | undefined {
  const rules = lines.flatMap((line, index) => (isHorizontalRule(line) ? [index] : []));
  return rules.at(-2);
}

function promptBoxBody(content: string): string {
  const lines = linesOf(content);
  const top = promptBoxTop(lines);
  if (top === undefined) return '';
  const bottom = lines.findIndex((line, index) => index > top && isHorizontalRule(line));
  return content.slice(lineStartOffset(content, lines, top + 1), lineStartOffset(content, lines, bottom === -1 ? lines.length : bottom));
}

function abovePromptBox(content: string): string {
  const lines = linesOf(content);
  const top = promptBoxTop(lines);
  return top === undefined ? content : content.slice(0, lineStartOffset(content, lines, top));
}

const lastNonEmptyLine = (content: string): string => linesOf(content).findLast((line) => !isBlank(line)) ?? '';

function afterLastHorizontalRule(content: string): string {
  const lines = linesOf(content);
  const lastRule = lines.findLastIndex(isHorizontalRule);
  return lastRule === -1 ? content : sliceFromLine(content, lines, lastRule + 1);
}

const namedRegions: Readonly<Record<string, (input: DetectionInput) => string>> = {
  osc_title: (input) => input.title,
  osc_progress: (input) => input.progress,
  whole_recent: (input) => input.screen,
  prompt_box_body: (input) => promptBoxBody(input.screen),
  above_prompt_box: (input) => abovePromptBox(input.screen),
  last_non_empty_above_prompt_box: (input) => lastNonEmptyLine(abovePromptBox(input.screen)),
  after_last_horizontal_rule: (input) => afterLastHorizontalRule(input.screen),
};

const countedRegions: Readonly<Record<string, (content: string, count: number) => string>> = {
  bottom_lines: bottomLines,
  bottom_non_empty_lines: bottomNonEmptyLines,
  top_non_empty_lines: topNonEmptyLines,
};

// An unknown region is refused when the manifest loads, as Herdr's validation does, so no rule silently reads nothing.
function compileRegion(region: Region): (input: DetectionInput) => string {
  const named = Object.hasOwn(namedRegions, region) ? namedRegions[region] : undefined;
  if (named !== undefined) return named;
  const [, name = '', count = ''] = /^(\w+)\(([1-9]\d*)\)$/.exec(region) ?? [];
  const counted = Object.hasOwn(countedRegions, name) ? countedRegions[name] : undefined;
  if (counted === undefined) throw new Error(`unknown manifest region "${region}"`);
  return (input) => counted(input.screen, Number(count));
}

function compileGate(gate: ManifestGate): CompiledGate {
  return {
    contains: (gate.contains ?? []).map((needle) => needle.toLowerCase()),
    regex: (gate.regex ?? []).map(compileRustRegex),
    lineRegex: (gate.line_regex ?? []).map(compileRustRegex),
    all: (gate.all ?? []).map(compileGate),
    any: (gate.any ?? []).map(compileGate),
    not: (gate.not ?? []).map(compileGate),
  };
}

function compileRule(rule: ManifestRule): CompiledRule {
  return {
    id: rule.id,
    state: rule.state ?? 'unknown',
    priority: rule.priority ?? 0,
    region: compileRegion(rule.region ?? 'whole_recent'),
    visibleIdle: rule.visible_idle === true,
    visibleBlocker: rule.visible_blocker === true,
    skipStateUpdate: rule.skip_state_update === true,
    gate: compileGate(rule),
  };
}

export function compileManifest(manifest: AgentManifest): CompiledManifest {
  return { id: manifest.id, names: [manifest.id, ...manifest.aliases], rules: manifest.rules.map(compileRule) };
}

function gateMatches(gate: CompiledGate, text: string, lowerText: string): boolean {
  const matches = (nested: CompiledGate): boolean => gateMatches(nested, text, lowerText);
  return (
    gate.contains.every((needle) => lowerText.includes(needle)) &&
    gate.regex.every((regex) => regex.test(text)) &&
    gate.lineRegex.every((regex) => linesOf(text).some((line) => regex.test(line))) &&
    gate.all.every(matches) &&
    (gate.any.length === 0 || gate.any.some(matches)) &&
    !gate.not.some(matches)
  );
}

const ruleMatches = (rule: CompiledRule, input: DetectionInput): boolean => {
  const text = rule.region(input);
  return gateMatches(rule.gate, text, text.toLowerCase());
};

// Herdr keeps the highest priority and, on a tie, the earlier rule; a known agent that matches nothing is idle.
export function classify(manifest: CompiledManifest, input: DetectionInput): Classification {
  const matched = manifest.rules.reduce<CompiledRule | undefined>((best, rule) => (best !== undefined && best.priority >= rule.priority) || !ruleMatches(rule, input) ? best : rule, undefined);
  if (matched === undefined) return { state: 'idle', rule: fallbackIdleRule, visibleIdle: false, visibleBlocker: false, skipStateUpdate: false };
  return {
    state: matched.state,
    rule: matched.id,
    visibleIdle: matched.visibleIdle && matched.state === 'idle',
    visibleBlocker: matched.visibleBlocker && matched.state === 'blocked',
    skipStateUpdate: matched.skipStateUpdate,
  };
}

export const manifestNamed = (manifests: readonly CompiledManifest[], name: string): CompiledManifest | undefined => manifests.find((manifest) => manifest.names.includes(name));
