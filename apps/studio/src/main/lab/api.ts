import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { LabAccountProject, LabActiveTemplate, LabPage, LabPin } from '@studio/events';
import { LAB_MCP, LabLoginRequired } from './oauth.js';

const LAB_ORIGIN = 'https://lab.smarto.food';

export interface LabRelease { version: string; revision: string; pin?: LabPin }
export interface LabProjectFiles {
  id: string;
  name: string;
  revision: string;
  ownerProjectId?: number;
  source?: { kind: 'internal' | 'external' };
  files: Record<string, string>;
  releases?: LabRelease[];
}

export class LabDenied extends Error {}
export class LabConflict extends Error {}
export class LabLibraryUnavailable extends Error {}
export class LabProjectDataUnavailable extends Error {}

type LabTool = 'staff.projects.list' | 'staff.lab.projects.list' | 'staff.lab.projects.files'
  | 'staff.lab.projects.read' | 'staff.lab.projects.patch' | 'staff.lab.projects.release' | 'staff.storefront.read';

type LabFileIndex = Omit<LabProjectFiles, 'files'> & { files: Array<{ path: string; size: number }> };
type LabReleasedProject = Omit<LabProjectFiles, 'files' | 'releases'> & { release: LabRelease };
interface LabAssignment {
  project: string;
  revision?: string;
  sites?: Array<{ host: string; surface: string }>;
  surfaces?: { guest?: { template?: LabPin } };
}

function unwrap<T>(value: unknown): T {
  const body = value as { ok?: boolean; result?: T; error?: { code?: string } | string };
  if (body?.ok === true && body.result !== undefined) return body.result;
  const code = typeof body?.error === 'string' ? body.error : body?.error?.code;
  if (code === 'Unauthorized' || code === 'Unauthenticated') throw new LabLoginRequired();
  if (code === 'Forbidden' || code === 'NotFound' || code === 'ExternalSourceReadOnly') throw new LabDenied();
  if (code === 'Conflict') throw new LabConflict();
  throw new Error('Lab request failed');
}

type LabCall = <T>(name: LabTool, args: Record<string, unknown>) => Promise<T>;

async function withLab<T>(accessToken: string, operation: (call: LabCall) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'onlook-lab', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(LAB_MCP), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'error' },
    fetch: async (target, options) => {
      const response = await fetch(target, { ...options, redirect: 'error' });
      if (response.status === 401) throw new LabLoginRequired();
      return response;
    },
  });
  try {
    await client.connect(transport, { timeout: 20_000 });
    return await operation(async (name, args) => {
      const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 90_000 });
      const text = Array.isArray(reply.content) ? reply.content.find((part) => part.type === 'text')?.text : undefined;
      return unwrap(reply.structuredContent ?? (typeof text === 'string' ? JSON.parse(text) : undefined));
    });
  } finally {
    await client.close();
  }
}

export function callLab<T extends LabAccountProject[] | LabPage | Pick<LabProjectFiles, 'id' | 'revision'>>(
  accessToken: string, name: LabTool, args: Record<string, unknown> = {},
): Promise<T> {
  return withLab(accessToken, (call) => call<T>(name, args));
}

export function readLabDraft(accessToken: string, projectId: number, id: string, revision?: string): Promise<LabProjectFiles> {
  return withLab(accessToken, async (call) => {
    const index = await call<LabFileIndex>('staff.lab.projects.files', { projectId, id, ...(revision ? { revision } : {}) });
    if (index.id !== id || !/^[0-9a-f]{40}$/.test(index.revision) || (revision && index.revision !== revision)) throw new LabDenied();
    // Flex routes whole-tree reads separately. Read explicit files from one pinned revision.
    const files: Record<string, string> = Object.create(null);
    let paths: string[] = [];
    let bytes = 0;
    async function readBatch(): Promise<void> {
      const batch = await call<LabProjectFiles>('staff.lab.projects.read', { projectId, id, revision: index.revision, paths });
      if (batch.id !== id || batch.revision !== index.revision) throw new LabDenied();
      for (const path of paths) {
        if (!Object.hasOwn(batch.files, path) || typeof batch.files[path] !== 'string') throw new Error('Lab source is incomplete');
        files[path] = batch.files[path];
      }
      paths = [];
      bytes = 0;
    }
    for (const file of index.files) {
      if (paths.length > 0 && (paths.length === 64 || bytes + file.size > 2_000_000)) await readBatch();
      paths.push(file.path);
      bytes += file.size;
    }
    if (paths.length > 0) await readBatch();
    return { ...index, files };
  });
}

async function projectAssignment(call: LabCall, projectId: number): Promise<LabAssignment | undefined> {
  const { assignment } = await call<{ assignment?: LabAssignment }>('staff.storefront.read', { projectId, target: 'active' });
  return assignment?.project === String(projectId) ? assignment : undefined;
}

export async function readLabProject(accessToken: string, projectId: number): Promise<{ origin: string; pin?: LabPin; revision?: string }> {
  const assignment = await withLab(accessToken, (call) => projectAssignment(call, projectId));
  const guest = assignment?.sites?.find(({ surface }) => surface === 'guest');
  if (!guest || !/^[a-z0-9][a-z0-9.-]{0,247}\.[a-z][a-z0-9-]{0,62}$/i.test(guest.host)) throw new LabProjectDataUnavailable();
  return { origin: new URL('https://' + guest.host).origin, pin: assignment?.surfaces?.guest?.template, revision: assignment?.revision };
}

export function sameLabPin(left: LabPin | undefined, right: LabPin | undefined): boolean {
  return !!left && !!right && left.digest === right.digest && left.package === right.package && left.version === right.version;
}

export function readLabRelease(accessToken: string, projectId: number, id: string, version: string): Promise<LabReleasedProject> {
  return withLab(accessToken, (call) => call('staff.lab.projects.release', { projectId, id, version }));
}

export function readActiveLabTemplate(accessToken: string, projectId: number): Promise<LabActiveTemplate | undefined> {
  return withLab(accessToken, async (call) => {
    const pin = (await projectAssignment(call, projectId))?.surfaces?.guest?.template;
    if (!pin) return undefined;
    const checked = new Set<string>();
    // Lab searches project titles, so a renamed project can need the unfiltered catalog.
    for (const query of [pin.package.slice(0, 120), '']) {
      let page = 1;
      while (page <= 1000) {
        const found = await call<LabPage>('staff.lab.projects.list', { projectId, scope: 'all', kind: 'template', query, page });
        const exact = found.projects.find((source) => sameLabPin(source.latestRelease?.pin, pin));
        if (exact) return { pin, source: exact };
        for (const source of found.projects) {
          if (!source.latestRelease || checked.has(source.id) || source.latestRelease.pin?.package !== pin.package) continue;
          checked.add(source.id);
          const release = await call<LabReleasedProject>('staff.lab.projects.release', { projectId, id: source.id, version: pin.version })
            .catch((error: unknown) => { if (!(error instanceof LabDenied)) throw error; });
          if (sameLabPin(release?.release.pin, pin)) return { pin, source };
        }
        if (!found.next || found.next <= page) break;
        page = found.next;
      }
    }
    return { pin };
  });
}

export async function readPublicLab(id: string, revision?: string): Promise<LabProjectFiles> {
  const response = await fetch(`${LAB_ORIGIN}/api/author`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35_000),
    headers: { 'Content-Type': 'application/json', Origin: LAB_ORIGIN },
    body: JSON.stringify({ operation: 'projects.read', input: { id, revision } }),
  });
  return unwrap<LabProjectFiles>(await response.json());
}

export async function readLabEdition(name: string): Promise<LabProjectFiles> {
  try {
    return await readEditionSource(name);
  } catch (error) {
    if (error instanceof LabDenied) throw new LabLibraryUnavailable();
    throw error;
  }
}

async function readEditionSource(name: string): Promise<LabProjectFiles> {
  // The storefront platform exposes the public edition registry as well as the Lab catalog.
  const response = await fetch('https://my.smarto.food/lab/api/projects.library', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(35_000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  });
  const { edition } = unwrap<{ edition: { name: string; project: string; revision: string } }>(await response.json());
  if (edition.name !== name || !/^tpl-[0-9a-f-]{36}$/.test(edition.project) || !/^[0-9a-f]{40}$/.test(edition.revision)) {
    throw new Error('Lab edition has no source revision');
  }
  const source = await readPublicLab(edition.project, edition.revision);
  if (source.id !== edition.project || source.revision !== edition.revision) throw new Error('Lab edition source mismatch');
  return source;
}
