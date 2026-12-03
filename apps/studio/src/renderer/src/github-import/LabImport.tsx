import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import type { LabAccountProject, LabActiveTemplate, LabImportCommand, LabImportResponse, LabKind, LabPage, LabScope, LabSource } from '@studio/events';
import { t } from '@studio/i18n';
import { studio } from '../bridge.js';
import { Dialog } from '../overlay/Dialog.js';
import './lab-import.css';

const request = (command: LabImportCommand): Promise<LabImportResponse> => studio().labImport(command)
  .catch(() => ({ kind: 'error', code: 'unavailable' }));
const empty: LabPage = { projects: [] };
const errors = {
  login: () => t('lab.error.login'),
  denied: () => t('lab.error.denied'),
  unsupported: () => t('lab.error.unsupported'),
  previewMissing: () => t('lab.error.previewMissing'),
  unavailable: () => t('lab.error.unavailable'),
  importFailed: () => t('lab.error.importFailed'),
  versionMissing: () => t('lab.error.versionMissing'),
  libraryUnavailable: () => t('lab.error.libraryUnavailable'),
  projectDataUnavailable: () => t('lab.error.projectDataUnavailable'),
  activeChanged: () => t('lab.error.activeChanged'),
  siteUnavailable: () => t('lab.error.siteUnavailable'),
};

type Selection = { kind: 'active' } | { kind: 'catalog'; source: LabSource };

export function LabImport({ onClose, onOpen, onConnectionChange }: {
  onClose(): void;
  onOpen?(path: string): void;
  onConnectionChange?(connected: boolean): void;
}): React.JSX.Element {
  const canImport = onOpen !== undefined;
  const [accounts, setAccounts] = useState<LabAccountProject[] | null>();
  const [previewInstalled, setPreviewInstalled] = useState(false);
  const [projectId, setProjectId] = useState(0);
  const [scope, setScope] = useState<LabScope>('mine');
  const [kind, setKind] = useState<LabKind>('template');
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const [page, setPage] = useState<LabPage>(empty);
  const [selection, setSelection] = useState<Selection>();
  const [site, setSite] = useState<{ projectId: number; template?: LabActiveTemplate; error?: string }>();
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState<'connect' | 'import' | 'disconnect'>();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const active = kind === 'template' && site?.projectId === projectId ? site.template : undefined;
  const selected: Selection | undefined = selection ?? (active?.source ? { kind: 'active' } : undefined);

  function applyAccount(response: LabImportResponse): void {
    if (response.kind === 'account') {
      setAccounts(response.projects);
      onConnectionChange?.(response.projects !== null);
      setPreviewInstalled(response.previewInstalled);
      setProjectId(response.projects?.[0]?.projectId ?? 0);
      setMessage('');
    } else if (response.kind === 'error') {
      setAccounts(null);
      setMessage(errors[response.code]());
    }
  }

  useEffect(() => {
    let active = true;
    void request({ kind: 'status' }).then((response) => { if (active) applyAccount(response); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!canImport || !projectId) return;
    let active = true;
    void request({ kind: 'active-template', projectId }).then((response) => {
      if (!active) return;
      if (response.kind === 'active-template') setSite({ projectId, template: response.template });
      if (response.kind === 'error') setSite({ projectId, error: errors[response.code]() });
    });
    return () => { active = false; };
  }, [canImport, projectId]);

  useEffect(() => {
    setPage(empty);
    setSelection(undefined);
    setVersion('');
    if (!canImport || !projectId) return;
    let active = true;
    setLoading(true);
    setMessage('');
    void request({ kind: 'list', projectId, scope, sourceKind: kind, query: applied, page: 1 }).then((response) => {
      if (!active) return;
      setLoading(false);
      if (response.kind === 'page') setPage(response.page);
      if (response.kind === 'error') setMessage(errors[response.code]());
    });
    return () => { active = false; };
  }, [canImport, projectId, scope, kind, applied]);

  async function connect(command: 'connect' | 'disconnect'): Promise<void> {
    setBusy(command);
    setMessage('');
    setCopied(false);
    applyAccount(await request({ kind: command }));
    setBusy(undefined);
  }

  async function copySignInLink(): Promise<void> {
    const response = await request({ kind: 'copy-sign-in-link' });
    if (response.kind === 'error') setMessage(errors[response.code]());
    if (response.kind === 'sign-in-link-copied') {
      setMessage('');
      setCopied(true);
    }
  }

  async function nextPage(next: number): Promise<void> {
    setLoading(true);
    const response = await request({ kind: 'list', projectId, scope, sourceKind: kind, query: applied, page: next });
    if (response.kind === 'page') {
      setPage({ ...response.page, projects: [...page.projects, ...response.page.projects] });
    } else if (response.kind === 'error') setMessage(errors[response.code]());
    setLoading(false);
  }

  async function importSource(choice: Selection, editDraft?: true): Promise<void> {
    const source = choice.kind === 'active' ? active?.source : choice.source;
    if (!source) return;
    setBusy('import');
    setMessage('');
    const response = await request(choice.kind === 'active' && active
      ? { kind: 'import', projectId, scope: 'active', source, pin: active.pin, ...(editDraft ? { editDraft } : {}) }
      : scope === 'public'
        ? { kind: 'import', projectId, scope, source, ...(version.trim() ? { version: version.trim() } : {}) }
        : { kind: 'import', projectId, scope, source });
    if (response.kind === 'workspace') onOpen?.(response.path);
    if (response.kind === 'error') setMessage(errors[response.code]());
    setBusy(undefined);
  }

  function close(): void {
    if (busy === 'connect') void request({ kind: 'cancel' });
    onClose();
  }

  return <Dialog isOpen purpose={busy === 'import' ? 'required' : 'info'} width={550}
    aria-labelledby="lab-import-title" onOpenChange={(open) => { if (!open && busy !== 'import') close(); }}
    data-testid="lab-import-dialog">
    <div className="lab-import">
      <h2 id="lab-import-title">Smartofood Lab</h2>
      {accounts === undefined && <p role="status">{t('lab.loading')}</p>}
      {accounts === null && <p>{busy === 'connect' ? t('lab.waiting') : canImport ? t('lab.description') : t('lab.connectDescription')}</p>}
      {busy === 'connect' && <p aria-live="polite">{t(copied ? 'lab.linkCopied' : 'lab.resumeSignIn')}</p>}
      {accounts?.length === 0 && <p>{t('lab.noAccounts')}</p>}
      {!canImport && accounts && accounts.length > 0 && <p role="status">{t('lab.connected')}</p>}
      {canImport && accounts && accounts.length > 0 && <>
        <fieldset disabled={busy !== undefined} className="lab-fields">
          <Selector label={t('lab.project')} value={String(projectId)} width="100%" placement="below" hasSearch
            searchPlaceholder={t('lab.search')} isDisabled={busy !== undefined}
            options={accounts.map((project) => ({ value: String(project.projectId),
              label: project.name ? `${project.name} (${project.projectId})` : String(project.projectId) }))}
            onChange={(value) => { if (Number(value) !== projectId) { setSite(undefined); setProjectId(Number(value)); } }} />
          <Selector label={t('lab.catalog')} value={scope} width="100%" placement="below" isDisabled={busy !== undefined}
            options={[{ value: 'mine', label: t('lab.mine') }, { value: 'public', label: t('lab.public') }]}
            onChange={(value) => { if (value === 'mine' || value === 'public') setScope(value); }} />
          <Selector label={t('lab.source')} value={kind} width="100%" placement="below" isDisabled={busy !== undefined}
            options={[{ value: 'template', label: t('lab.templates') }, { value: 'widget', label: t('lab.blocks') }]}
            onChange={(value) => { if (value === 'template' || value === 'widget') setKind(value); }} />
        </fieldset>
        {active && <button className="lab-live" type="button" aria-pressed={selected?.kind === 'active'}
          disabled={!active.source || busy !== undefined} onClick={() => setSelection({ kind: 'active' })} data-testid="lab-active-template">
          <span>{t('lab.onSite')}</span>
          <strong>{active.pin.package} {active.pin.version}</strong>
          {active.source ? <small>{active.source.name}</small> : <small>{t('lab.activeSourceMissing')}</small>}
        </button>}
        {kind === 'template' && site?.projectId === projectId && site.error && <p role="status">{site.error}</p>}
        <form className="lab-search" onSubmit={(event) => { event.preventDefault(); setApplied(query); }}>
          <input type="search" aria-label={t('lab.search')} placeholder={t('lab.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
          <Button type="submit" label={t('lab.search')} isDisabled={loading || busy !== undefined} />
        </form>
        {loading && page.projects.length === 0 && <p role="status">{t('lab.loading')}</p>}
        {!loading && page.projects.length === 0 && !message && <p>{t('lab.empty')}</p>}
        <div className="lab-results">
          {page.projects.map((source) => <button key={source.id} type="button" aria-pressed={selected?.kind === 'catalog' && selected.source.id === source.id}
            disabled={busy !== undefined} onClick={() => { setSelection({ kind: 'catalog', source }); setVersion(''); }}>{source.name}</button>)}
          {page.next !== undefined && <Button label={t('lab.more')} isDisabled={loading || busy !== undefined} onClick={() => { void nextPage(page.next!); }} />}
        </div>
        {scope === 'public' && selected?.kind === 'catalog' && selected.source.latestRelease && <label className="lab-version">{t('lab.version')}
          <input value={version} placeholder={selected.source.latestRelease.version}
            disabled={busy !== undefined} maxLength={100} onChange={(event) => setVersion(event.target.value)} />
        </label>}
        {!previewInstalled && <p>{t('lab.error.previewMissing')}</p>}
      </>}
      {message && <p role="alert">{message}</p>}
      <div className="lab-footer">
        <Button label={t('lab.close')} isDisabled={busy === 'import'} onClick={close} />
        {busy === 'connect' && <Button label={t('lab.copySignInLink')} onClick={() => { void copySignInLink(); }} />}
        {accounts && <Button label={t('lab.disconnect')} isDisabled={busy !== undefined} onClick={() => { void connect('disconnect'); }} />}
        {accounts === null && busy !== 'connect' && <Button variant="primary" label={t('lab.connect')} isDisabled={busy !== undefined} onClick={() => { void connect('connect'); }} />}
        {selected?.kind === 'active' && active?.source?.ownerProjectId === projectId && <Button label={t('lab.editDraft')}
          isDisabled={!previewInstalled || busy !== undefined} onClick={() => { void importSource(selected, true); }} />}
        {canImport && accounts && accounts.length > 0 && <Button variant="primary" label={busy === 'import' ? t('lab.importing') : t('lab.open')}
          isDisabled={!selected || !previewInstalled || (loading && selected.kind !== 'active') || busy !== undefined}
          onClick={() => { if (selected) void importSource(selected); }} />}
      </div>
    </div>
  </Dialog>;
}
