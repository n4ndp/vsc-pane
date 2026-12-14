import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

type ProfileName = 'user' | 'clean';

interface RunSettings {
  readonly codeExecutable: string;
  readonly profiles: readonly ProfileName[];
  readonly keepScratch: boolean;
}

const repositoryRoot = resolve(__dirname, '..', '..', '..');
const userConfigDir = join(homedir(), '.config', 'Code', 'User');
const userExtensionsDir = join(homedir(), '.vscode', 'extensions');

function readSettings(argv: readonly string[], env: NodeJS.ProcessEnv): RunSettings {
  const requested = argv.filter((value): value is ProfileName => value === 'user' || value === 'clean');
  return {
    codeExecutable: env['VSHELL_E2E_CODE'] ?? '/usr/share/code/code',
    profiles: requested.length > 0 ? requested : ['user', 'clean'],
    keepScratch: env['VSHELL_E2E_KEEP'] === '1',
  };
}

function copyIfPresent(source: string, target: string): void {
  if (existsSync(source)) cpSync(source, target, { recursive: true });
}

// The clean profile keeps the same VS Code setup but gives the shell a home with a stock .bashrc.
function profileEnvironment(profile: ProfileName, scratch: string): Record<string, string> {
  if (profile === 'user') return { VSHELL_E2E_PROFILE: profile };
  const home = join(scratch, 'clean-home');
  mkdirSync(home);
  cpSync('/etc/skel/.bashrc', join(home, '.bashrc'));
  return { VSHELL_E2E_PROFILE: profile, HOME: home, PATH: `${join(homedir(), '.local', 'bin')}:${process.env['PATH'] ?? ''}` };
}

async function runProfile(profile: ProfileName, settings: RunSettings): Promise<number> {
  const scratch = mkdtempSync(join(tmpdir(), `vsc-shell-e2e-${profile}-`));
  const userDataDir = join(scratch, 'user-data');
  const extensionsDir = join(scratch, 'extensions');
  const workspace = join(scratch, 'workspace', 'vsc-shell-e2e');
  mkdirSync(join(userDataDir, 'User'), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  copyIfPresent(join(userConfigDir, 'settings.json'), join(userDataDir, 'User', 'settings.json'));
  copyIfPresent(join(userConfigDir, 'keybindings.json'), join(userDataDir, 'User', 'keybindings.json'));
  copyIfPresent(userExtensionsDir, extensionsDir);
  console.log(`[${profile}] scratch ${scratch}`);
  const exitCode = await runTests({
    vscodeExecutablePath: settings.codeExecutable,
    extensionDevelopmentPath: repositoryRoot,
    extensionTestsPath: join(__dirname, 'suite.js'),
    launchArgs: [workspace, '--user-data-dir', userDataDir, '--extensions-dir', extensionsDir, '--disable-workspace-trust'],
    extensionTestsEnv: { ...profileEnvironment(profile, scratch), VSHELL_E2E_SCRATCH: scratch },
  }).then(
    () => 0,
    (error: unknown) => {
      console.error(`[${profile}] failed: ${String(error)}`);
      return 1;
    },
  );
  if (exitCode === 0 && !settings.keepScratch) rmSync(scratch, { recursive: true, force: true });
  return exitCode;
}

// Agent sessions export CLAUDE* variables; terminals under test must not look nested inside one.
function stripAgentSessionVariables(env: NodeJS.ProcessEnv): void {
  Object.keys(env)
    .filter((key) => key.startsWith('CLAUDE'))
    .forEach((key) => {
      Reflect.deleteProperty(env, key);
    });
}

async function main(): Promise<void> {
  stripAgentSessionVariables(process.env);
  const settings = readSettings(process.argv.slice(2), process.env);
  const results: number[] = [];
  for (const profile of settings.profiles) results.push(await runProfile(profile, settings));
  process.exitCode = results.some((code) => code !== 0) ? 1 : 0;
}

void main();
