import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';

const extensionId = 'n4ndp.vsc-shell';

async function extensionActivates(): Promise<void> {
  const extension = vscode.extensions.getExtension(extensionId);
  assert.ok(extension, `${extensionId} is installed`);
  await extension.activate();
  assert.equal(extension.isActive, true);
}

function profileHasExpectedHome(): Promise<void> {
  const profile = process.env['VSHELL_E2E_PROFILE'];
  const bashrc = readFileSync(join(process.env['HOME'] ?? '', '.bashrc'), 'utf8');
  const stockBashrc = readFileSync('/etc/skel/.bashrc', 'utf8');
  assert.equal(bashrc === stockBashrc, profile === 'clean', `profile ${String(profile)} uses the expected .bashrc`);
  return Promise.resolve();
}

export const scenarios: Readonly<Record<string, () => Promise<void>>> = {
  extensionActivates,
  profileHasExpectedHome,
};
