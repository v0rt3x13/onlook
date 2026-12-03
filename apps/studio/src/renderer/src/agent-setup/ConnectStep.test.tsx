import '../testing/dom.js';
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CLAUDE_LOGIN_COMMAND, type HarnessId, type LabAccountProject, type LabImportCommand, type LabImportResponse } from '@studio/events';
import { t } from '@studio/i18n';
import { deferred, installBridge } from '../testing/bridge.js';
import { takeComplaints } from '../testing/dom.js';
import { resetSettingsPrimeForTests, useSettingsStore } from '../settings/store.js';
import { ConnectStep } from './ConnectStep.js';
import { resetAgentSetupForTesting, seedAgentSetupForShowroom } from './store.js';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  container?.remove();
  root = undefined;
  container = undefined;
  resetAgentSetupForTesting();
  resetSettingsPrimeForTests();
  expect(takeComplaints()).toEqual([]);
});

test('onboarding puts Lab in its own card and can resume Flex sign-in', async () => {
  const calls: LabImportCommand['kind'][] = [];
  const approval = deferred<LabImportResponse>();
  let projects: LabAccountProject[] | null = null;
  installBridge({
    labImport: async (command) => {
      calls.push(command.kind);
      if (command.kind === 'connect') {
        const response = await approval.promise;
        if (response.kind === 'account') projects = response.projects;
        return response;
      }
      if (command.kind === 'copy-sign-in-link') return { kind: 'sign-in-link-copied' };
      if (command.kind === 'disconnect') projects = null;
      return { kind: 'account', previewInstalled: true, projects };
    },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container!);
    root.render(<ConnectStep entryPoint="onboarding" onContinue={() => {}} />);
  });
  const card = () => container!.querySelector<HTMLElement>('[data-testid="onboarding-project-sources"]')!;
  const button = () => card().querySelector<HTMLButtonElement>('[data-testid="onboarding-connect-lab"]')!;
  const dialogButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="lab-import-dialog"] button')]
    .find((item) => item.textContent?.trim() === label)!;
  expect(container.querySelector('[data-testid="onboarding-agent-row"]')!.contains(button())).toBe(false);
  expect(button().textContent).toBe(t('lab.connectAction'));
  await act(async () => { button().click(); });
  const dialog = document.querySelector<HTMLElement>('[data-testid="lab-import-dialog"]')!;
  const connect = [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === t('lab.connect'))!;
  await act(async () => { connect.click(); });
  const copy = [...dialog.querySelectorAll('button')].find((button) => button.textContent?.trim() === t('lab.copySignInLink'))!;
  await act(async () => { copy.click(); });
  expect(dialog.textContent).toContain(t('lab.linkCopied'));
  await act(async () => { approval.settle({ kind: 'account', projects: [{ projectId: 100012 }], previewInstalled: true }); });
  expect(calls).toEqual(['status', 'status', 'connect', 'copy-sign-in-link']);
  expect(dialog.textContent).toContain(t('lab.connected'));
  expect(card().querySelector('[role="status"]')?.textContent).toBe(t('onboarding.tile.connected'));
  expect(button().textContent).toBe(t('onboarding.agents.manage'));

  await act(async () => { root!.render(<ConnectStep key="restored" entryPoint="onboarding" onContinue={() => {}} />); });
  expect(card().querySelector('[role="status"]')?.textContent).toBe(t('onboarding.tile.connected'));
  expect(button().textContent).toBe(t('onboarding.agents.manage'));
  await act(async () => { button().click(); });
  await act(async () => { dialogButton(t('lab.disconnect')).click(); });
  expect(card().textContent).not.toContain(t('onboarding.tile.connected'));
  expect(button().textContent).toBe(t('lab.connectAction'));
});

test('a preferred agent is saved to Settings and passed to the next onboarding step', async () => {
  const saved: HarnessId[] = [];
  const completed: Array<HarnessId | undefined> = [];
  installBridge({
    settingsSetHarness: async ({ harness }) => { saved.push(harness); return { harness }; },
    chromeSlots: () => {},
    labImport: async () => ({ kind: 'account', projects: null, previewInstalled: true }),
  });
  seedAgentSetupForShowroom({
    claude: { status: 'signed-in', command: CLAUDE_LOGIN_COMMAND, email: 'designer@onlook.test' },
    codex: { status: 'ready', email: 'designer@onlook.test' },
    touched: { claude: true, codex: true },
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  await act(async () => {
    root = createRoot(container!);
    root.render(<ConnectStep entryPoint="onboarding" aside={<div />} onContinue={(harness) => { completed.push(harness); }} />);
  });
  const codex = container.querySelector<HTMLElement>('[data-testid="onboarding-tile-codex"]')!;
  await act(async () => { codex.querySelector<HTMLButtonElement>('[data-make-preferred]')!.click(); });
  expect(saved).toEqual(['codex']);
  expect(useSettingsStore.getState().harness).toBe('codex');
  expect(codex.querySelector('[data-preferred-star]')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => { container!.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(); });
  expect(completed).toEqual(['codex']);
  await act(async () => {
    root!.render(<ConnectStep key="returned" entryPoint="onboarding" aside={<div />} onContinue={(harness) => { completed.push(harness); }} />);
  });
  expect(container.querySelector('[data-testid="onboarding-tile-codex"] [data-preferred-star]')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => { container!.querySelector<HTMLButtonElement>('[data-testid="onboarding-continue"]')!.click(); });
  expect(completed).toEqual(['codex', 'codex']);
});
