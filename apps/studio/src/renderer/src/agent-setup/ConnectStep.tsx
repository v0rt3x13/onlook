import { useCallback, useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import type { HarnessId, SetupEntryPoint } from '@studio/events';
import { t } from '@studio/i18n';
import { HarnessTile } from '@studio/onboarding-ui';
import { markFor } from '@studio/onboarding-ui/state';
import { OnboardingAccount, OnboardingDisplayHeading, OnboardingFooter, OnboardingHeading } from '../onboarding/OnboardingParts.js';
import { OnboardingShell } from '../onboarding/OnboardingShell.js';
import { canContinue, skipsDetectedSetup } from './gate.js';
import { sendTelemetry } from '../canvas/telemetry.js';
import { TILE_GLYPHS } from './glyphs.js';
import { claudeTileState, codexTileState } from '../agents/mapping.js';
import { SetupDialogHost, setupStrings } from './SetupDialogHost.js';
import { useAgentSetupStore, type AgentSetupState } from './store.js';
import { useSettingsStore } from '../settings/store.js';
import { LabImport } from '../github-import/LabImport.js';
import { FolderIcon } from '../icons/glyphs.js';
import { studio } from '../bridge.js';

export type ConnectFacts = Pick<AgentSetupState, 'claude' | 'claudeSettled' | 'codex' | 'codexSignInAttempted' | 'touched'>;

interface ConnectFooterProps {
  hasBack?: boolean;
  onBack?: () => void;
  onSkip?: () => void;
}

export interface ConnectStepViewProps extends ConnectFooterProps {
  facts: ConnectFacts;
  isContinueEnabled: boolean;
  onTap: (harness: HarnessId) => void;
  onContinue: (preferred?: HarnessId) => void;
  aside?: React.ReactNode;
  preferred?: HarnessId;
  onMakePreferred?: (harness: HarnessId) => void;
  onConnectLab?: () => void;
  labConnected?: boolean;
}

const CONNECTION_PANEL = { border: '0.5px solid var(--color-border)', borderRadius: 12, overflow: 'hidden' } as const;
const CONNECTION_ICON = {
  width: 40, height: 40, flex: '0 0 auto', display: 'grid', placeItems: 'center',
  borderRadius: 10, background: 'color-mix(in srgb, var(--color-text-primary) 10%, transparent)',
} as const;

export function ConnectStepView({ facts, isContinueEnabled: enabled, onTap, onContinue, hasBack = false, onBack, onSkip, aside, preferred, onMakePreferred, onConnectLab, labConnected = false }: ConnectStepViewProps): React.JSX.Element {
  const strings = setupStrings().ui;
  const split = aside !== undefined;
  const claudeTile = claudeTileState(facts);
  const codexTile = codexTileState(facts);
  const hasChoice = [claudeTile, codexTile].filter((tile) => markFor(tile) === 'connected').length > 1;
  const preference = (harness: HarnessId): { isPreferred?: boolean; onMakePreferred?: () => void } =>
    !split || !hasChoice ? {} : { isPreferred: preferred === harness, ...(onMakePreferred ? { onMakePreferred: () => onMakePreferred(harness) } : {}) };
  return (
    <OnboardingShell data-testid="onboarding-agents" aside={aside} headerEnd={split ? <OnboardingAccount /> : undefined}>
      <VStack width="100%" gap={8} align="start">
        {split
          ? <OnboardingDisplayHeading title="onboarding.agents.title" subtitle="onboarding.agents.subtitle" />
          : <OnboardingHeading title="onboarding.agents.title" subtitle="onboarding.agents.subtitle" />}
        {/* Beside a picture the agents stack as rows, so each one's loading and done states read down the list. */}
        <HStack width="100%" align="stretch" data-testid="onboarding-agent-row"
          gap={split ? 0 : 2}
          style={split ? { ...CONNECTION_PANEL, flexDirection: 'column' } : undefined}>
          <HarnessTile tile={claudeTile} strings={strings} glyphs={TILE_GLYPHS} onSelect={() => onTap('claude')} {...preference('claude')} layout={split ? 'row' : 'tile'} testId="onboarding-tile-claude" />
          <HarnessTile tile={codexTile} strings={strings} glyphs={TILE_GLYPHS} onSelect={() => onTap('codex')} {...preference('codex')} layout={split ? 'row' : 'tile'} hasDivider={split} testId="onboarding-tile-codex" />
          <HarnessTile tile={{ kind: 'coming-soon', id: 'opencode' }} strings={strings} glyphs={TILE_GLYPHS} layout={split ? 'row' : 'tile'} hasDivider={split} testId="onboarding-tile-coming-soon-opencode" />
          <HarnessTile tile={{ kind: 'coming-soon', id: 'other' }} strings={strings} glyphs={TILE_GLYPHS} layout={split ? 'row' : 'tile'} hasDivider={split} testId="onboarding-tile-coming-soon-other" />
        </HStack>
        {onConnectLab && (
          <section aria-label={t('lab.projectSources')} style={{ width: '100%' }} data-testid="onboarding-project-sources">
            <VStack width="100%" gap={2} align="start">
              <Text type="supporting" weight="medium" color="secondary">{t('lab.projectSources')}</Text>
              <HStack width="100%" align="center" gap={3} style={{ ...CONNECTION_PANEL, minHeight: 72, padding: '12px 20px' }}>
                <span aria-hidden="true" style={CONNECTION_ICON}><Icon icon={FolderIcon} size="md" color="inherit" /></span>
                <VStack gap={0} align="start" style={{ flex: 1, minWidth: 0 }}>
                  <Text type="large" weight="medium" color="primary">Smartofood Lab</Text>
                  {labConnected ? (
                    <HStack gap={1.5} align="center" role="status">
                      <span aria-hidden="true" style={{
                        width: 8, height: 8, flex: '0 0 auto', borderRadius: '50%',
                        ...({ cornerShape: 'round' } as React.CSSProperties),
                        background: 'var(--color-icon-teal)',
                      }} />
                      <Text type="supporting" color="secondary">{strings.mark.connected}</Text>
                    </HStack>
                  ) : <Text type="supporting" color="secondary">{t('lab.sourceSummary')}</Text>}
                </VStack>
                <Button label={labConnected ? strings.manage : t('lab.connectAction')} variant={labConnected ? 'secondary' : 'primary'}
                  size="md" onClick={onConnectLab} data-testid="onboarding-connect-lab" />
              </HStack>
            </VStack>
          </section>
        )}
      </VStack>
      <OnboardingFooter
        hasBack={hasBack}
        {...(onBack === undefined ? {} : { onBack })}
        {...(onSkip === undefined ? {} : { onSkip })}
        isContinueEnabled={enabled}
        onContinue={onContinue}
      />
    </OnboardingShell>
  );
}

export interface ConnectStepProps extends ConnectFooterProps {
  entryPoint: SetupEntryPoint;
  onContinue: (preferred?: HarnessId) => void;
  aside?: React.ReactNode;
}

export function ConnectStep({ entryPoint, onContinue, hasBack, onBack, onSkip, aside }: ConnectStepProps): React.JSX.Element {
  const claude = useAgentSetupStore((s) => s.claude);
  const claudeSettled = useAgentSetupStore((s) => s.claudeSettled);
  const codex = useAgentSetupStore((s) => s.codex);
  const codexSignInAttempted = useAgentSetupStore((s) => s.codexSignInAttempted);
  const touched = useAgentSetupStore((s) => s.touched);
  const [open, setOpen] = useState<HarnessId | null>(null);
  const [labOpen, setLabOpen] = useState(false);
  const [labConnected, setLabConnected] = useState(false);
  const [first, setFirst] = useState<HarnessId | undefined>(undefined);
  const savedPreferred = useSettingsStore((s) => s.isPrimed ? s.harness : undefined);
  const setPreferred = useSettingsStore((s) => s.setHarness);

  const tap = useCallback(
    (harness: HarnessId): void => {
      if (skipsDetectedSetup(useAgentSetupStore.getState(), harness)) sendTelemetry({ event: 'agent_setup_skipped', properties: { provider: harness, entry_point: entryPoint } });
      setOpen(harness);
      const { tapClaude, tapCodex } = useAgentSetupStore.getState();
      void (harness === 'claude' ? tapClaude(entryPoint) : tapCodex());
    },
    [entryPoint],
  );
  const close = useCallback((): void => setOpen(null), []);

  useEffect(() => {
    if (entryPoint !== 'onboarding' || labOpen) return;
    let active = true;
    void studio().labImport({ kind: 'status' }).then((response) => {
      if (active && response.kind === 'account') setLabConnected(response.projects !== null);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [entryPoint, labOpen]);

  const facts: ConnectFacts = { claude, claudeSettled, codex, codexSignInAttempted, touched };
  const connected = (['claude', 'codex'] as const).filter((harness) => markFor(harness === 'claude' ? claudeTileState(facts) : codexTileState(facts)) === 'connected');
  const firstConnected = connected[0];
  useEffect(() => {
    if (first === undefined && firstConnected !== undefined) setFirst(firstConnected);
  }, [first, firstConnected]);
  const preferred = savedPreferred !== undefined && connected.includes(savedPreferred) ? savedPreferred : first !== undefined && connected.includes(first) ? first : firstConnected;
  return (
    <>
      <ConnectStepView
        facts={facts}
        isContinueEnabled={canContinue(facts)}
        onTap={tap}
        onContinue={() => onContinue(preferred)}
        aside={aside}
        {...(preferred === undefined ? {} : { preferred })}
        onMakePreferred={(harness) => {
          void setPreferred(harness);
        }}
        {...(hasBack === undefined ? {} : { hasBack })}
        {...(onBack === undefined ? {} : { onBack })}
        {...(onSkip === undefined ? {} : { onSkip })}
        {...(entryPoint === 'onboarding' ? { labConnected, onConnectLab: () => setLabOpen(true) } : {})}
      />
      {labOpen && <LabImport onClose={() => setLabOpen(false)} onConnectionChange={setLabConnected} />}
      {open === null ? null : (
        <SetupDialogHost
          key={open}
          harness={open}
          entryPoint={entryPoint}
          onClose={close}
          onSwitchHarness={() => tap(open === 'claude' ? 'codex' : 'claude')}
        />
      )}
    </>
  );
}
