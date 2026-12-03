import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { LabAccountProject, LabPage } from '@studio/events';
import { LAB_MCP, LabLoginRequired } from './oauth.js';

const LAB_ORIGIN = 'https://lab.smarto.food';

export interface LabRelease { version: string; revision: string }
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
  | 'staff.lab.projects.read' | 'staff.lab.projects.patch' | 'staff.storefront.read';

type LabFileIndex = Omit<LabProjectFiles, 'files'> & { files: Array<{ path: string; size: number }> };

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

export function readLabDraft(accessToken: string, projectId: number, id: string): Promise<LabProjectFiles> {
  return withLab(accessToken, async (call) => {
    const index = await call<LabFileIndex>('staff.lab.projects.files', { projectId, id });
    if (index.id !== id || !/^[0-9a-f]{40}$/.test(index.revision)) throw new LabDenied();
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

export function readLabProjectOrigin(accessToken: string, projectId: number): Promise<string> {
  return withLab(accessToken, async (call) => {
    const data = await call<{ assignment?: { project: string; sites?: Array<{ host: string; surface: string }> } }>(
      'staff.storefront.read', { projectId, target: 'active' },
    );
    const guest = data.assignment?.sites?.find(({ surface }) => surface === 'guest');
    if (data.assignment?.project !== String(projectId) || !guest || !/^[a-z0-9][a-z0-9.-]{0,247}\.[a-z][a-z0-9-]{0,62}$/i.test(guest.host)) {
      throw new LabProjectDataUnavailable();
    }
    return new URL('https://' + guest.host).origin;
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
