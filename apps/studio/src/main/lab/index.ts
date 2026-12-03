import { app, clipboard, safeStorage, shell } from 'electron';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { IPC_INVOKE, type LabAccountProject, type LabImportResponse, type LabPage } from '@studio/events';
import { handle } from '../ipc/bridge.js';
import { stateRoot } from '../state/root.js';
import { callLab, LabDenied, readLabEdition, readPublicLab, type LabProjectFiles } from './api.js';
import { connectLab, LabLoginRequired, renewLabSession, type LabSession } from './oauth.js';
import { BLOCK_HOST, STANDARD_HOST, expandLabBlock, expandLabTemplate, hasLabPreview, LabPreviewMissing, LabUnsupported, makeLabWorkspace } from './workspace.js';

const isSourceId = (id: unknown): id is string =>
  typeof id === 'string' && /^tpl-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
const isProjectId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;
const sessionPath = (): string => join(stateRoot(), 'smartofood-flex-lab-session');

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
          const { source, scope, projectId, demo, version } = command;
          if (!isSourceId(source?.id) || !isProjectId(projectId) || !['public', 'mine'].includes(scope)
            || !['template', 'widget'].includes(source.kind) || !['cafe', 'restaurant'].includes(demo)) throw new LabDenied();
          const resources = labResources();
          if (!hasLabPreview(resources)) throw new LabPreviewMissing();
          const { accessToken } = await currentSession();
          const read = (revision?: string): Promise<LabProjectFiles> => scope === 'public'
            ? readPublicLab(source.id, revision)
            : callLab(accessToken, 'staff.lab.projects.read', { projectId, id: source.id, ...(revision ? { revision } : {}) });
          let project = await read();
          const release = version ? project.releases?.find((item) => item.version === version)
            : scope === 'public' ? project.releases?.[0] : undefined;
          if (version && !release) return { kind: 'error', code: 'versionMissing' };
          const published = release?.revision;
          if (published && published !== project.revision) project = await read(published);
          if (project.id !== source.id) throw new LabDenied();
          let host: LabProjectFiles | undefined;
          if (source.kind === 'widget') {
            const block = await expandLabBlock(project, readLabEdition);
            const target = block === project ? BLOCK_HOST : STANDARD_HOST;
            host = await expandLabTemplate(await readPublicLab(target.id, target.revision), readLabEdition);
            project = block;
          } else {
            project = await expandLabTemplate(project, readLabEdition);
          }
          const path = await makeLabWorkspace({ parent: join(stateRoot(), 'lab-imports'), resources, project, demo, host });
          return { kind: 'workspace', path };
        }
      }
    } catch (error) {
      if (error instanceof LabLoginRequired || (error instanceof Error && error.name === 'AbortError')) return { kind: 'error', code: 'login' };
      if (error instanceof LabDenied) return { kind: 'error', code: 'denied' };
      if (error instanceof LabUnsupported) return { kind: 'error', code: 'unsupported' };
      if (error instanceof LabPreviewMissing) return { kind: 'error', code: 'previewMissing' };
      return { kind: 'error', code: command.kind === 'import' ? 'importFailed' : 'unavailable' };
    }
    return { kind: 'error', code: 'unavailable' };
  });
}
