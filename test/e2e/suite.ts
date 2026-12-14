import { scenarios } from './scenarios';

interface Outcome {
  readonly name: string;
  readonly error?: string;
}

async function runScenario(name: string, scenario: () => Promise<void>): Promise<Outcome> {
  return scenario().then(
    () => ({ name }),
    (error: unknown) => ({ name, error: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
  );
}

export async function run(): Promise<void> {
  const profile = process.env['VSHELL_E2E_PROFILE'] ?? 'unknown';
  const outcomes: Outcome[] = [];
  for (const [name, scenario] of Object.entries(scenarios)) outcomes.push(await runScenario(name, scenario));
  outcomes.forEach(({ name, error }) => {
    console.log(`[${profile}] ${error === undefined ? 'PASS' : 'FAIL'} ${name}${error === undefined ? '' : `\n${error}`}`);
  });
  const failed = outcomes.filter((outcome) => outcome.error !== undefined).length;
  console.log(`[${profile}] ${String(outcomes.length - failed)}/${String(outcomes.length)} scenarios passed`);
  if (failed > 0) throw new Error(`${String(failed)} scenario(s) failed`);
}
