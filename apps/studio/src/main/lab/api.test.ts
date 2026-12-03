import { expect, spyOn, test } from 'bun:test';
import type { LabSource } from '@studio/events';
import { readActiveLabTemplate } from './api.js';
import { LAB_MCP } from './oauth.js';

test('finds the installed release by digest when its Lab project has a newer release', async () => {
  const projectId = 100012;
  const pin = { package: 'storefront-standard', version: '1.0.24', digest: 'sha256:' + 'a'.repeat(64) };
  const wrong = { ...pin, digest: 'sha256:' + 'b'.repeat(64) };
  const next = { ...pin, version: '1.0.25', digest: 'sha256:' + 'c'.repeat(64) };
  const other: LabSource = {
    id: 'tpl-11111111-1111-4111-8111-111111111111', name: 'Another template', kind: 'template',
    ownerProjectId: projectId, latestRelease: { version: wrong.version, pin: wrong },
  };
  const source: LabSource = {
    id: 'tpl-22222222-2222-4222-8222-222222222222', name: 'Standard Storefront', kind: 'template',
    ownerProjectId: projectId, latestRelease: { version: next.version, pin: next },
  };
  const checked: string[] = [];
  const fetchFixture = async (...[url, options]: Parameters<typeof fetch>): Promise<Response> => {
    expect(String(url)).toBe(LAB_MCP);
    if (options?.method !== 'POST') return new Response(null, { status: 405 });
    const request = JSON.parse(String(options.body));
    const send = (result: unknown) => Response.json({ jsonrpc: '2.0', id: request.id, result });
    if (request.method === 'initialize') return send({
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Flex', version: 'test' },
    });
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const { name, arguments: args } = request.params;
    expect(args.projectId).toBe(projectId);
    const answer = (result: unknown) => send({ content: [{ type: 'text', text: JSON.stringify({ ok: true, result }) }] });
    if (name === 'staff.storefront.read') return answer({ assignment: { project: String(projectId), surfaces: { guest: { template: pin } } } });
    if (name === 'staff.lab.projects.list') {
      expect(args.query).toBe(pin.package);
      return answer(args.page === 1 ? { projects: [other], next: 2 } : { projects: [source] });
    }
    expect(name).toBe('staff.lab.projects.release');
    expect(args.version).toBe(pin.version);
    checked.push(args.id);
    return answer({ id: args.id, release: { pin: args.id === other.id ? wrong : pin } });
  };
  const mockFetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetchFixture, { preconnect: globalThis.fetch.preconnect }));
  try {
    expect(await readActiveLabTemplate('test-session', projectId)).toEqual({ pin, source });
    expect(checked).toEqual([other.id, source.id]);
  } finally {
    mockFetch.mockRestore();
  }
});
