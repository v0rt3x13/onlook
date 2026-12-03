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
  files: Record<string, string>;
  releases?: LabRelease[];
}

export class LabDenied extends Error {}

type LabTool = 'staff.projects.list' | 'staff.lab.projects.list' | 'staff.lab.projects.read';

function unwrap<T>(value: unknown): T {
  const body = value as { ok?: boolean; result?: T; error?: { code?: string } | string };
  if (body?.ok === true && body.result !== undefined) return body.result;
  const code = typeof body?.error === 'string' ? body.error : body?.error?.code;
  if (code === 'Unauthorized' || code === 'Unauthenticated') throw new LabLoginRequired();
  if (code === 'Forbidden' || code === 'NotFound') throw new LabDenied();
  throw new Error('Lab request failed');
}

export async function callLab<T extends LabAccountProject[] | LabPage | LabProjectFiles>(
  accessToken: string, name: LabTool, args: Record<string, unknown> = {},
): Promise<T> {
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
    const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 90_000 });
    const text = Array.isArray(reply.content) ? reply.content.find((part) => part.type === 'text')?.text : undefined;
    return unwrap<T>(reply.structuredContent ?? (typeof text === 'string' ? JSON.parse(text) : undefined));
  } finally {
    await client.close();
  }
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
