import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Outcome } from './suite';

type ProfileName = 'user' | 'clean';

interface RunSettings {
  readonly codeExecutable: string;
  readonly profiles: readonly ProfileName[];
  readonly keepScratch: boolean;
  readonly timeoutMs: number;
}

const repositoryRoot = resolve(__dirname, '..', '..', '..');
const userConfigDir = join(homedir(), '.config', 'Code', 'User');
const userExtensionsDir = join(homedir(), '.vscode', 'extensions');
const pollIntervalMs = 500;

function readSettings(argv: readonly string[], env: NodeJS.ProcessEnv): RunSettings {
  const requested = argv.filter((value): value is ProfileName => value === 'user' || value === 'clean');
  return {
    codeExecutable: env['VSHELL_E2E_CODE'] ?? '/usr/share/code/code',
    profiles: requested.length > 0 ? requested : ['user', 'clean'],
    keepScratch: env['VSHELL_E2E_KEEP'] === '1',
    timeoutMs: Number(env['VSHELL_E2E_TIMEOUT_MS'] ?? '900000'),
  };
}

function copyIfPresent(source: string, target: string): void {
  if (existsSync(source)) cpSync(source, target, { recursive: true });
}

// Test windows start from the user's settings without the first-run sign-in dialog of the AI features.
function writeTestSettings(source: string, target: string): void {
  const userSettings = existsSync(source) ? readFileSync(source, 'utf8') : '{}';
  writeFileSync(target, userSettings.replace('{', '{\n  "chat.disableAIFeatures": true,'));
}

// The clean profile keeps the same VS Code setup but gives the shell a home with a stock .bashrc.
function profileEnvironment(profile: ProfileName, scratch: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const withoutAgentSession = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('CLAUDE')));
  if (profile === 'user') return withoutAgentSession;
  const home = join(scratch, 'clean-home');
  mkdirSync(home);
  cpSync('/etc/skel/.bashrc', join(home, '.bashrc'));
  return { ...withoutAgentSession, HOME: home, PATH: `${join(homedir(), '.local', 'bin')}:${env['PATH'] ?? ''}` };
}

// A reloaded extension host does not reliably inherit the launch environment, so the driver gets its inputs in code.
function writeDriverExtension(scratch: string, profile: ProfileName): string {
  const driverDir = join(scratch, 'driver');
  mkdirSync(driverDir);
  const manifest = { name: 'vsc-shell-e2e-driver', publisher: 'n4ndp', version: '0.0.0', engines: { vscode: '^1.150.0' }, main: './driver.js', activationEvents: ['*'] };
  writeFileSync(join(driverDir, 'package.json'), JSON.stringify(manifest));
  const entry = join(repositoryRoot, 'out', 'test', 'e2e', 'driver.js');
  const inputs = [scratch, profile, homedir()].map((value) => JSON.stringify(value)).join(', ');
  writeFileSync(join(driverDir, 'driver.js'), `exports.activate = () => { void require(${JSON.stringify(entry)}).start(${inputs}); };\n`);
  return driverDir;
}

function prepareScratch(profile: ProfileName): { scratch: string; args: string[] } {
  const scratch = mkdtempSync(join(tmpdir(), `vsc-shell-e2e-${profile}-`));
  const userDataDir = join(scratch, 'user-data');
  const extensionsDir = join(scratch, 'extensions');
  const workspace = join(scratch, 'workspace', 'vsc-shell-e2e');
  mkdirSync(join(userDataDir, 'User'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeTestSettings(join(userConfigDir, 'settings.json'), join(userDataDir, 'User', 'settings.json'));
  copyIfPresent(join(userConfigDir, 'keybindings.json'), join(userDataDir, 'User', 'keybindings.json'));
  copyIfPresent(userExtensionsDir, extensionsDir);
  const driverDir = writeDriverExtension(scratch, profile);
  const args = [workspace, '--new-window', '--user-data-dir', userDataDir, '--extensions-dir', extensionsDir, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes', '--disable-updates', `--extensionDevelopmentPath=${repositoryRoot}`, `--extensionDevelopmentPath=${driverDir}`];
  return { scratch, args };
}

async function waitForResults(resultsPath: string, code: ChildProcess, timeoutMs: number): Promise<Outcome[]> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(resultsPath)) {
    if (Date.now() > deadline) return [{ name: 'run', error: `no results after ${String(timeoutMs)} ms` }];
    if (code.exitCode !== null && code.exitCode !== 0) return [{ name: 'run', error: `VS Code exited with code ${String(code.exitCode)}` }];
    await new Promise((done) => setTimeout(done, pollIntervalMs));
  }
  return JSON.parse(readFileSync(resultsPath, 'utf8')) as Outcome[];
}

// VS Code keeps writing logs while it shuts down, so the scratch directory is removed only after it exits.
async function stopCode(code: ChildProcess): Promise<void> {
  if (code.exitCode !== null) return;
  const exited = new Promise((done) => code.once('exit', done));
  code.kill();
  await exited;
}

function report(profile: ProfileName, outcomes: readonly Outcome[]): boolean {
  outcomes.forEach(({ name, error }) => {
    console.log(`[${profile}] ${error === undefined ? 'PASS' : 'FAIL'} ${name}${error === undefined ? '' : `\n${error}`}`);
  });
  const failed = outcomes.filter((outcome) => outcome.error !== undefined).length;
  console.log(`[${profile}] ${String(outcomes.length - failed)}/${String(outcomes.length)} scenarios passed`);
  return failed === 0;
}

async function runProfile(profile: ProfileName, settings: RunSettings): Promise<boolean> {
  const { scratch, args } = prepareScratch(profile);
  console.log(`[${profile}] scratch ${scratch}`);
  const code = spawn(settings.codeExecutable, args, { env: profileEnvironment(profile, scratch, process.env), stdio: 'ignore' });
  const passed = report(profile, await waitForResults(join(scratch, 'results.json'), code, settings.timeoutMs));
  await stopCode(code);
  if (passed && !settings.keepScratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  return passed;
}

async function main(): Promise<void> {
  const settings = readSettings(process.argv.slice(2), process.env);
  const results: boolean[] = [];
  for (const profile of settings.profiles) results.push(await runProfile(profile, settings));
  process.exitCode = results.every(Boolean) ? 0 : 1;
}

void main();
