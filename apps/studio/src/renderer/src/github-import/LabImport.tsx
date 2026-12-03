import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import type { LabAccountProject, LabDemo, LabImportCommand, LabImportResponse, LabKind, LabPage, LabScope, LabSource } from '@studio/events';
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
};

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
  const [demo, setDemo] = useState<LabDemo>('cafe');
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const [page, setPage] = useState<LabPage>(empty);
  const [selected, setSelected] = useState<LabSource>();
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState<'connect' | 'import' | 'disconnect'>();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);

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
    setPage(empty);
    setSelected(undefined);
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

  async function importSource(source: LabSource): Promise<void> {
    setBusy('import');
    setMessage('');
    const response = await request(scope === 'public'
      ? { kind: 'import', projectId, scope, source, demo, ...(version.trim() ? { version: version.trim() } : {}) }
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
          <label>{t('lab.project')}<select value={projectId} disabled={loading} onChange={(event) => setProjectId(Number(event.target.value))}>
            {accounts.map((project) => <option key={project.projectId} value={project.projectId}>
              {project.name ? `${project.name} (${project.projectId})` : project.projectId}
            </option>)}
          </select></label>
          <label>{t('lab.catalog')}<select value={scope} disabled={loading} onChange={(event) => setScope(event.target.value as LabScope)}>
            <option value="mine">{t('lab.mine')}</option><option value="public">{t('lab.public')}</option>
          </select></label>
          <label>{t('lab.source')}<select value={kind} disabled={loading} onChange={(event) => setKind(event.target.value as LabKind)}>
            <option value="template">{t('lab.templates')}</option><option value="widget">{t('lab.blocks')}</option>
          </select></label>
          {scope === 'public' && <label>{t('lab.demo')}<select value={demo} onChange={(event) => setDemo(event.target.value as LabDemo)}>
            <option value="cafe">{t('lab.cafe')}</option><option value="restaurant">{t('lab.restaurant')}</option>
          </select></label>}
        </fieldset>
        <form className="lab-search" onSubmit={(event) => { event.preventDefault(); setApplied(query); }}>
          <input type="search" aria-label={t('lab.search')} placeholder={t('lab.search')} value={query} onChange={(event) => setQuery(event.target.value)} />
          <Button type="submit" label={t('lab.search')} isDisabled={loading || busy !== undefined} />
        </form>
        {loading && page.projects.length === 0 && <p role="status">{t('lab.loading')}</p>}
        {!loading && page.projects.length === 0 && !message && <p>{t('lab.empty')}</p>}
        <div className="lab-results">
          {page.projects.map((source) => <button key={source.id} type="button" aria-pressed={selected?.id === source.id}
            disabled={busy !== undefined} onClick={() => { setSelected(source); setVersion(''); }}>{source.name}</button>)}
          {page.next !== undefined && <Button label={t('lab.more')} isDisabled={loading || busy !== undefined} onClick={() => { void nextPage(page.next!); }} />}
        </div>
        {scope === 'public' && selected?.latestRelease && <label className="lab-version">{t('lab.version')}
          <input value={version} placeholder={selected.latestRelease.version}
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
        {canImport && accounts && accounts.length > 0 && <Button variant="primary" label={busy === 'import' ? t('lab.importing') : t('lab.open')}
          isDisabled={!selected || !previewInstalled || loading || busy !== undefined}
          onClick={() => { if (selected) void importSource(selected); }} />}
      </div>
    </div>
  </Dialog>;
}
