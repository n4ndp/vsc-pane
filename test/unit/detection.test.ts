import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { classify, compileManifest, compileRustRegex, fallbackIdleRule, manifestNamed, type ManifestRule, type Region } from '../../src/domain/detection';
import { bundledManifests } from '../../src/domain/manifests/bundled';
import { createScreen } from '../../src/emulator/screen';

const fixturesDir = join(__dirname, '..', '..', '..', 'test', 'fixtures', 'agents');

const manifestOf = (rules: readonly ManifestRule[]): ReturnType<typeof compileManifest> =>
  compileManifest({ id: 'probe', version: '1', min_engine_version: 1, updated_at: '', aliases: [], rules });

const screenOnly = (screen: string): { screen: string; title: string; progress: string } => ({ screen, title: '', progress: '' });

const matchesIn = (region: Region, regex: string, screen: string): boolean =>
  classify(manifestOf([{ id: 'probe', state: 'blocked', region, regex: [regex] }]), screenOnly(screen)).state === 'blocked';

// A captured agent screen is replayed into a real emulator, so the test reads the text the extension classifies.
async function fixtureInput(name: string): Promise<{ screen: string; title: string; progress: string }> {
  const lines = readFileSync(join(fixturesDir, name), 'utf8').replace(/\n$/, '').split('\n');
  const screen = createScreen({ columns: 100, rows: lines.length + 2, snapshot: '' });
  screen.write(lines.join('\r\n'));
  return screen.whenParsed(() => screen.detectionInput());
}

const agent = (name: string): ReturnType<typeof compileManifest> => {
  const manifest = manifestNamed(bundledManifests, name);
  assert.ok(manifest, `${name} has a manifest`);
  return manifest;
};

describe('Rust regex translation', () => {
  it('is case-sensitive unless the pattern starts with (?i)', () => {
    assert.equal(compileRustRegex('esc to cancel').test('Esc to cancel'), false);
    assert.equal(compileRustRegex('(?i)esc to cancel').test('Esc to cancel'), true);
  });

  it('anchors ^ to the text unless the pattern starts with (?m)', () => {
    assert.equal(compileRustRegex('^b').test('a\nb'), false);
    assert.equal(compileRustRegex('(?m)^b').test('a\nb'), true);
  });

  it('reads \\x{...} as a code point and \\z as the end of the text', () => {
    assert.equal(compileRustRegex('^\\x{2733} ').test('✳ Claude'), true);
    assert.equal(compileRustRegex('done\\z').test('done\n'), false);
    assert.equal(compileRustRegex('done\\n\\z').test('done\n'), true);
  });

  it('matches any Unicode digit with \\d and keeps an escaped backslash literal', () => {
    assert.equal(compileRustRegex('^\\d$').test('٣'), true);
    assert.equal(compileRustRegex('^\\\\d$').test('\\d'), true);
  });
});

describe('manifest regions', () => {
  it('bottom_non_empty_lines starts at the nth non-blank line from the bottom and keeps what follows', () => {
    assert.equal(matchesIn('bottom_non_empty_lines(2)', '^b\\n\\nc\\n\\z', 'a\nb\n\nc\n'), true);
    assert.equal(matchesIn('bottom_non_empty_lines(2)', 'a', 'a\nb\n\nc\n'), false);
  });

  it('bottom_lines and top_non_empty_lines count lines from either end', () => {
    assert.equal(matchesIn('bottom_lines(2)', '^\\nc\\n\\z', 'a\nb\n\nc\n'), true);
    assert.equal(matchesIn('top_non_empty_lines(2)', '^\\na\\nb\\n\\z', '\na\nb\n\nc\n'), true);
  });

  it('prompt_box_body is the text between the last two horizontal rules', () => {
    const screen = 'answer\n────\n❯ hi\n────\nfooter\n';
    assert.equal(matchesIn('prompt_box_body', '^❯ hi\\n\\z', screen), true);
    assert.equal(matchesIn('above_prompt_box', '^answer\\n\\z', screen), true);
    assert.equal(matchesIn('last_non_empty_above_prompt_box', '^answer\\z', 'answer\n\n────\n❯\n────\n'), true);
  });

  it('after_last_horizontal_rule is the whole text when there is no rule', () => {
    assert.equal(matchesIn('after_last_horizontal_rule', '^a\\nb\\n\\z', 'a\nb\n'), true);
    assert.equal(matchesIn('after_last_horizontal_rule', '^footer\\n\\z', 'a\n───\nfooter\n'), true);
  });

  it('a short rule counts only when nothing follows it on the line', () => {
    assert.equal(matchesIn('after_last_horizontal_rule', '^x\\n\\z', 'a\n── \nx\n'), true);
    assert.equal(matchesIn('after_last_horizontal_rule', '^a\\n', 'a\n── text\nx\n'), true);
  });

  it('osc regions read the title and the progress report', () => {
    const manifest = manifestOf([
      { id: 'title', state: 'working', region: 'osc_title', regex: ['^⠋ '] },
      { id: 'progress', state: 'idle', region: 'osc_progress', regex: ['^4;0'] },
    ]);
    assert.equal(classify(manifest, { screen: '', title: '⠋ Working', progress: '' }).rule, 'title');
    assert.equal(classify(manifest, { screen: '', title: '', progress: '4;0;' }).rule, 'progress');
  });

  it('refuses an unknown region when the manifest is compiled', () => {
    assert.throws(() => manifestOf([{ id: 'bad', region: 'bottom_rows(2)' as Region }]), /unknown manifest region/);
  });
});

describe('classification', () => {
  it('keeps the highest priority and the earlier rule on a tie', () => {
    const manifest = manifestOf([
      { id: 'first', state: 'working', priority: 10, contains: ['x'] },
      { id: 'second', state: 'blocked', priority: 10, contains: ['x'] },
      { id: 'higher', state: 'idle', priority: 20, contains: ['y'] },
    ]);
    assert.equal(classify(manifest, screenOnly('x')).rule, 'first');
    assert.equal(classify(manifest, screenOnly('x y')).rule, 'higher');
  });

  it('matches contains without case and combines all, any and not gates', () => {
    const manifest = manifestOf([{ id: 'gate', state: 'blocked', contains: ['Do You Trust'], any: [{ contains: ['yes'] }, { contains: ['ok'] }], not: [{ line_regex: ['^skip$'] }] }]);
    assert.equal(classify(manifest, screenOnly('do you trust\nok\n')).state, 'blocked');
    assert.equal(classify(manifest, screenOnly('do you trust\n')).state, 'idle');
    assert.equal(classify(manifest, screenOnly('do you trust\nyes\nskip\n')).state, 'idle');
  });

  it('reads a known agent that matches no rule as plain idle', () => {
    assert.deepEqual(classify(manifestOf([{ id: 'never', state: 'working', contains: ['never'] }]), screenOnly('prompt\n')), {
      state: 'idle',
      rule: fallbackIdleRule,
      visibleIdle: false,
      visibleBlocker: false,
      skipStateUpdate: false,
    });
  });

  it('reports visible and skip flags of the rule that matched', () => {
    const manifest = manifestOf([
      { id: 'viewer', state: 'unknown', priority: 2, contains: ['viewer'], skip_state_update: true },
      { id: 'box', state: 'idle', priority: 1, contains: ['box'], visible_idle: true },
    ]);
    assert.equal(classify(manifest, screenOnly('box viewer')).skipStateUpdate, true);
    assert.equal(classify(manifest, screenOnly('box')).visibleIdle, true);
  });
});

describe('bundled manifests', () => {
  it('compile Herdr claude and agy rules and find agents by alias', () => {
    assert.equal(agent('claude').rules.length, 17);
    assert.equal(agent('agy').rules.length, 7);
    assert.equal(manifestNamed(bundledManifests, 'claude-code')?.id, 'claude');
    assert.equal(manifestNamed(bundledManifests, 'antigravity')?.id, 'agy');
    assert.equal(manifestNamed(bundledManifests, 'bash'), undefined);
  });

  for (const profile of ['user', 'clean']) {
    it(`classify claude screens captured on the ${profile} profile`, async () => {
      assert.equal(classify(agent('claude'), await fixtureInput(`claude-idle-after-answer-${profile}.txt`)).state, 'idle');
      const permission = classify(agent('claude'), await fixtureInput(`claude-bash-permission-${profile}.txt`));
      assert.equal(permission.state, 'blocked', permission.rule);
    });

    it(`classify the clipped agy trust dialog captured on the ${profile} profile`, async () => {
      assert.deepEqual(classify(agent('agy'), await fixtureInput(`agy-trust-clipped-${profile}.txt`)).rule, 'trust_prompt_clipped');
    });
  }

  it('read claude working from its spinner title and idle from its progress report', () => {
    assert.equal(classify(agent('claude'), { screen: '', title: '⠂ Claude Code', progress: '' }).state, 'working');
    assert.equal(classify(agent('claude'), { screen: '', title: '', progress: '4;0;' }).state, 'idle');
  });

  it('do not block agy when its transcript quotes the trust dialog above the prompt', () => {
    const quoted = ['Do you trust the contents of this project?', 'Accessing workspace:', ...Array.from({ length: 12 }, (_, index) => `answer line ${String(index)}`), '> '].join('\n');
    assert.notEqual(classify(agent('agy'), screenOnly(`${quoted}\n`)).state, 'blocked');
  });
});
