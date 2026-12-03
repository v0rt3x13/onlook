import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Text } from '@astryxdesign/core/Text';
import type { LabDraftResponse } from '@studio/events';
import { t } from '@studio/i18n';
import { studio } from '../bridge.js';

const errorText = {
  login: () => t('lab.error.login'),
  denied: () => t('lab.error.denied'),
  conflict: () => t('lab.error.conflict'),
  libraryChanged: () => t('lab.error.libraryChanged'),
  saveFailed: () => t('lab.error.saveFailed'),
};

async function request(command: 'status' | 'save'): Promise<LabDraftResponse> {
  try {
    return await studio().labDraft(command);
  } catch {
    return { kind: 'error', code: 'saveFailed' };
  }
}

export function LabDraft(): React.JSX.Element | null {
  const [link, setLink] = useState<Extract<LabDraftResponse, { kind: 'linked' }>>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void request('status').then((result) => {
      if (active && result.kind === 'linked') setLink(result);
    });
    return () => { active = false; };
  }, []);

  if (!link) return null;

  async function save(): Promise<void> {
    setBusy(true);
    setMessage('');
    const result = await request('save');
    if (result.kind === 'error') setMessage(errorText[result.code]());
    if (result.kind === 'saved') setMessage(t('lab.draft.saved'));
    if (result.kind === 'unchanged') setMessage(t('lab.draft.unchanged'));
    if (result.kind === 'unlinked') setMessage(t('lab.error.saveFailed'));
    setBusy(false);
  }

  return <div style={{ padding: '8px 18px', display: 'grid', gap: 6, justifyItems: 'start' }}>
    <Text type="supporting" color="secondary">{link.projectId} · {link.name}</Text>
    <Button size="sm" label={t(busy ? 'lab.draft.saving' : 'lab.draft.save')} isDisabled={busy} onClick={() => { void save(); }} />
    {message && <Text type="supporting" role="status">{message}</Text>}
  </div>;
}
