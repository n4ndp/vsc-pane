import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { afterReloadScenarios, reloadWindow, scenarios, type Scenario } from './scenarios';
import { scratchFile } from './support';
import { supervisorScenarios } from './supervisor-scenarios';

export interface Outcome {
  readonly name: string;
  readonly error?: string;
}

async function runScenario(name: string, scenario: Scenario): Promise<Outcome> {
  return scenario().then(
    () => ({ name }),
    (error: unknown) => ({ name, error: error instanceof Error ? (error.stack ?? error.message) : String(error) }),
  );
}

async function runAll(entries: readonly (readonly [string, Scenario])[]): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const [name, scenario] of entries) outcomes.push(await runScenario(name, scenario));
  return outcomes;
}

// VSHELL_E2E_ONLY=name,name runs only those scenarios and skips the reload, for working on one scenario; it is also the
// only way to run the supervisor scenarios, which spend model quota.
function selectedScenarios(only: string): (readonly [string, Scenario])[] {
  const names = only.split(',');
  return Object.entries({ ...scenarios, ...supervisorScenarios }).filter(([name]) => names.includes(name));
}

// A window reload restarts the extension host; the marker carries the first half of the results across it.
export async function runSuite(): Promise<Outcome[] | 'reloading'> {
  const only = process.env['VSHELL_E2E_ONLY'];
  if (only !== undefined && only !== '') return runAll(selectedScenarios(only));
  const reloadMarker = scratchFile('reload-marker.json');
  if (!existsSync(reloadMarker)) {
    writeFileSync(reloadMarker, JSON.stringify(await runAll(Object.entries(scenarios))));
    reloadWindow();
    return 'reloading';
  }
  const before = JSON.parse(readFileSync(reloadMarker, 'utf8')) as Outcome[];
  rmSync(reloadMarker);
  return [...before, ...(await runAll(Object.entries(afterReloadScenarios)))];
}
