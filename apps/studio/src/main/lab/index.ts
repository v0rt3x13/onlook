import { app, clipboard, safeStorage, shell } from 'electron';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { IPC_INVOKE, type LabAccountProject, type LabDraftResponse, type LabImportResponse, type LabPage } from '@studio/events';
import { handle } from '../ipc/bridge.js';
import { stateRoot } from '../state/root.js';
import { knownProject } from '../workspace/store.js';
import { callLab, LabConflict, LabDenied, LabLibraryUnavailable, LabProjectDataUnavailable, readActiveLabTemplate, readLabDraft, readLabEdition, readLabProject, readLabRelease, readPublicLab, sameLabPin, type LabProjectFiles } from './api.js';
import { LabLibraryChanged, labDraftTarget, registerLabDraft, saveLabDraft } from './draft.js';
import { LabSiteUnavailable, readLabSite } from './site.js';
import { connectLab, LabLoginRequired, renewLabSession, type LabSession } from './oauth.js';
import { BLOCK_HOST, STANDARD_HOST, expandLabBlock, expandLabTemplate, hasLabPreview, LabPreviewMissing, LabUnsupported, makeLabWorkspace, readLabSitePages } from './workspace.js';

const isSourceId = (id: unknown): id is string =>
  typeof id === 'string' && /^tpl-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const isProjectId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;
const sessionPath = (): string => join(stateRoot(), 'smartofood-flex-lab-session');
const importsPath = (): string => join(stateRoot(), 'lab-imports');

interface PendingConnection { controller: AbortController; url?: string }
let pendingConnect: PendingConnection | undefined;
let session: LabSession | undefined;
let refresh: Promise<LabSession> | undefined;

async function save(value: LabSession): Promise<void> {
  if (safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')) {
    const path = sessionPath();
    await writeFile(path + '.new', safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
    await rename(path + '.new', path);
  }
  session = value;
}

async function readSession(): Promise<LabSession> {
  if (session) return session;
  try {
    if (safeStorage.isEncryptionAvailable()) {
      session = JSON.parse(safeStorage.decryptString(await readFile(sessionPath()))) as LabSession;
      if (typeof session?.accessToken === 'string' && typeof session.clientId === 'string') return session;
    }
  } catch {
    // A missing file, or a token encrypted by a different system user, needs a new consent.
  }
  session = undefined;
  throw new LabLoginRequired();
}

async function currentSession(): Promise<LabSession> {
  const saved = await readSession();
  if (saved.expiresAt > Date.now() + 60_000) return saved;
  refresh ??= renewLabSession(saved).then(async (value) => {
    if (session !== saved) throw new LabLoginRequired();
    await save(value);
    return value;
  }).finally(() => { refresh = undefined; });
  return refresh;
}

async function disconnect(): Promise<void> {
  pendingConnect?.controller.abort();
  await refresh?.catch(() => undefined);
  session = undefined;
  await rm(sessionPath(), { force: true });
}

function labResources(): string {
  return app.isPackaged ? join(process.resourcesPath, 'lab-preview') : join(app.getAppPath(), 'build', 'lab-preview');
}

async function account(): Promise<LabImportResponse> {
  const previewInstalled = hasLabPreview(labResources());
  try {
    const active = await currentSession();
    const projects = await callLab<LabAccountProject[]>(active.accessToken, 'staff.projects.list');
    return { kind: 'account', projects: projects.filter((project) => isProjectId(project.projectId)), previewInstalled };
  } catch (error) {
    if (!(error instanceof LabLoginRequired)) throw error;
    return { kind: 'account', projects: null, previewInstalled };
  }
}

export function registerLabImportHandlers(): void {
  handle(IPC_INVOKE.labSitePages, async ({ root }) => {
    const workspace = knownProject(root);
    return workspace ? readLabSitePages(importsPath(), workspace.sourcePath) : [];
  }, () => []);
  handle(IPC_INVOKE.labDraft, async ({ root }, command): Promise<LabDraftResponse> => {
    try {
      const workspace = knownProject(root);
      if (!workspace) return { kind: 'unlinked' };
      const origin = workspace.sourcePath;
      if (command === 'status') {
        const target = await labDraftTarget(importsPath(), origin);
        return target ? { kind: 'linked', ...target } : { kind: 'unlinked' };
      }
      if (command === 'save') {
        const kind = await saveLabDraft(importsPath(), origin, root, async (patch) => {
          const { accessToken } = await currentSession();
          return callLab(accessToken, 'staff.lab.projects.patch', { ...patch });
        });
        return { kind };
      }
      return { kind: 'unlinked' };
    } catch (error) {
      if (error instanceof LabLoginRequired) return { kind: 'error', code: 'login' };
      if (error instanceof LabDenied) return { kind: 'error', code: 'denied' };
      if (error instanceof LabConflict) return { kind: 'error', code: 'conflict' };
      if (error instanceof LabLibraryChanged) return { kind: 'error', code: 'libraryChanged' };
      return { kind: 'error', code: 'saveFailed' };
    }
  }, () => ({ kind: 'unlinked' }));

  handle(IPC_INVOKE.labImport, async (_event, command): Promise<LabImportResponse> => {
    try {
      switch (command.kind) {
        case 'status': return await account();
        case 'cancel': pendingConnect?.controller.abort(); return await account();
        case 'disconnect': await disconnect(); return await account();
        case 'copy-sign-in-link': {
          if (!pendingConnect?.url || pendingConnect.controller.signal.aborted) return { kind: 'error', code: 'unavailable' };
          clipboard.writeText(pendingConnect.url);
          return { kind: 'sign-in-link-copied' };
        }
        case 'connect': {
          if (pendingConnect) return { kind: 'error', code: 'unavailable' };
          const connecting: PendingConnection = { controller: new AbortController() };
          pendingConnect = connecting;
          try {
            const value = await connectLab((url) => {
              connecting.url = url;
              return shell.openExternal(url);
            }, connecting.controller.signal);
            connecting.controller.signal.throwIfAborted();
            await save(value);
            return await account();
          } finally {
            pendingConnect = undefined;
          }
        }
        case 'active-template': {
          if (!isProjectId(command.projectId)) throw new LabDenied();
          const { accessToken } = await currentSession();
          return { kind: 'active-template', template: await readActiveLabTemplate(accessToken, command.projectId) };
        }
        case 'list': {
          if (!isProjectId(command.projectId) || !['mine', 'public'].includes(command.scope)
            || !['template', 'widget'].includes(command.sourceKind) || typeof command.query !== 'string'
            || !Number.isSafeInteger(command.page) || command.page < 1) throw new LabDenied();
          const { accessToken } = await currentSession();
          let next = command.page;
          let page: LabPage;
          // Lab applies its kind and name filters after paging its repositories.
          for (let scanned = 0; ; scanned += 1) {
            page = await callLab<LabPage>(accessToken, 'staff.lab.projects.list', {
              projectId: command.projectId, kind: command.sourceKind, scope: command.scope,
              query: command.query.trim().slice(0, 100), page: next,
            });
            if (page.projects.length > 0 || !page.next || page.next <= next || scanned === 7) break;
            next = page.next;
          }
          return { kind: 'page', page };
        }
        case 'import': {
          const { source, scope, projectId } = command;
          if (!isSourceId(source?.id) || !isProjectId(projectId) || !['public', 'mine', 'active'].includes(scope)
            || !['template', 'widget'].includes(source.kind) || (scope === 'active' && source.kind !== 'template')) throw new LabDenied();
          const resources = labResources();
          if (!hasLabPreview(resources)) throw new LabPreviewMissing();
          const { accessToken } = await currentSession();
          const site = await readLabProject(accessToken, projectId);
          let project: LabProjectFiles;
          let allowDraftLink = scope === 'mine';
          if (scope === 'public') {
            const { version } = command;
            project = await readPublicLab(source.id);
            const release = version ? project.releases?.find((item) => item.version === version) : project.releases?.[0];
            if (version && !release) return { kind: 'error', code: 'versionMissing' };
            if (release && release.revision !== project.revision) project = await readPublicLab(source.id, release.revision);
          } else if (scope === 'active') {
            if (!sameLabPin(site.pin, command.pin)) return { kind: 'error', code: 'activeChanged' };
            const released = await readLabRelease(accessToken, projectId, source.id, command.pin.version);
            if (released.id !== source.id || !sameLabPin(released.release.pin, command.pin) || !/^[0-9a-f]{40}$/.test(released.release.revision)) {
              return { kind: 'error', code: 'versionMissing' };
            }
            project = await readLabDraft(accessToken, projectId, source.id, command.editDraft ? undefined : released.release.revision);
            if (command.editDraft && (project.ownerProjectId !== projectId || project.source?.kind !== 'internal')) throw new LabDenied();
            allowDraftLink = command.editDraft === true || released.revision === project.revision;
          } else {
            project = await readLabDraft(accessToken, projectId, source.id);
          }
          if (project.id !== source.id) throw new LabDenied();
          const draft = allowDraftLink && source.kind === 'template' && project.ownerProjectId === projectId && project.source?.kind === 'internal' ? project : undefined;
          let host: LabProjectFiles | undefined;
          if (source.kind === 'widget') {
            const block = await expandLabBlock(project, readLabEdition);
            const target = block === project ? BLOCK_HOST : STANDARD_HOST;
            host = await expandLabTemplate(await readPublicLab(target.id, target.revision), readLabEdition);
            project = block;
          } else {
            project = await expandLabTemplate(project, readLabEdition);
          }
          const composition = scope === 'active' ? await readLabSite(site.origin, projectId, command.pin, site.revision) : undefined;
          const path = await makeLabWorkspace({ parent: importsPath(), resources, project, host, projectOrigin: site.origin, site: composition });
          if (draft) {
            try {
              await registerLabDraft(importsPath(), path, projectId, draft, project);
            } catch (error) {
              await rm(path, { recursive: true, force: true });
              throw error;
            }
          }
          return { kind: 'workspace', path };
        }
      }
    } catch (error) {
      if (error instanceof LabLoginRequired || (error instanceof Error && error.name === 'AbortError')) return { kind: 'error', code: 'login' };
      if (error instanceof LabDenied) return { kind: 'error', code: 'denied' };
      if (error instanceof LabLibraryUnavailable) return { kind: 'error', code: 'libraryUnavailable' };
      if (error instanceof LabProjectDataUnavailable) return { kind: 'error', code: 'projectDataUnavailable' };
      if (error instanceof LabSiteUnavailable) return { kind: 'error', code: 'siteUnavailable' };
      if (error instanceof LabUnsupported) return { kind: 'error', code: 'unsupported' };
      if (error instanceof LabPreviewMissing) return { kind: 'error', code: 'previewMissing' };
      return { kind: 'error', code: command.kind === 'import' ? 'importFailed' : 'unavailable' };
    }
    return { kind: 'error', code: 'unavailable' };
  });
}
