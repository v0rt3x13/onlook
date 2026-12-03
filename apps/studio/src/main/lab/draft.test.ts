import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LabLibraryChanged, registerLabDraft, saveLabDraft, type LabPatch } from './draft.js';
import { makeLabWorkspace } from './workspace.js';

test('saves only changed author files to the linked Lab draft and advances its revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'onlook-lab-draft-'));
  try {
    const resources = join(root, 'resources');
    const imports = join(root, 'imports');
    await mkdir(join(resources, 'demo'), { recursive: true });
    await Promise.all(['demo.mjs', 'demo/menu.json', 'demo/product.json', 'demo/settings.json',
      'smartofood-storefront-sdk-0.2.0-legacy.137.tgz'].map((file) => writeFile(join(resources, file), '')));
    const id = 'tpl-11111111-1111-4111-8111-111111111111';
    const revision = '1'.repeat(40);
    const draft = { id, revision, name: 'Lab fixture', files: {
      'storefront.json': JSON.stringify({ name: 'lab-fixture', entry: 'src/entry.js' }),
      'src/entry.js': 'export const Visual = () => null;\n',
      'image.png.base64': Buffer.from([1, 0, 3]).toString('base64'),
    } };
    const library = 'src/parts/shared/index.js';
    const preview = { ...draft, files: { ...draft.files, [library]: 'export const shared = true;\n' } };
    const workspace = await makeLabWorkspace({ parent: imports, resources, project: preview, projectOrigin: 'https://100012.smarto.food' });
    await registerLabDraft(imports, workspace, 100012, draft, preview);

    const received: LabPatch[] = [];
    const commit = async (request: LabPatch) => {
      received.push(request);
      return { id, revision: String(received.length + 1).repeat(40) };
    };
    expect(await saveLabDraft(imports, workspace, workspace, commit)).toBe('unchanged');
    await writeFile(join(workspace, 'source/src/entry.js'), 'export const Visual = () => 1;\n');
    await writeFile(join(workspace, 'source/src/extra.js'), 'export const extra = true;\n');
    await writeFile(join(workspace, '.lab-preview/config.js'), 'export const projectOrigin = "https://example.test";\n');
    await rm(join(workspace, 'source/image.png'));
    expect(await saveLabDraft(imports, workspace, workspace, commit)).toBe('saved');
    expect(received).toEqual([{ id, projectId: 100012, revision, put: {
      'src/entry.js': 'export const Visual = () => 1;\n',
      'src/extra.js': 'export const extra = true;\n',
    }, delete: ['image.png.base64'] }]);
    expect(await saveLabDraft(imports, workspace, workspace, commit)).toBe('unchanged');

    await writeFile(join(workspace, 'source/src/extra.js'), 'export const extra = false;\n');
    const conflict = new Error('conflict');
    await expect(saveLabDraft(imports, workspace, workspace, async () => { throw conflict; })).rejects.toBe(conflict);
    expect(await saveLabDraft(imports, workspace, workspace, commit)).toBe('saved');
    expect(received[1]).toEqual({ id, projectId: 100012, revision: '2'.repeat(40), put: { 'src/extra.js': 'export const extra = false;\n' } });

    await writeFile(join(workspace, 'source', library), 'export const shared = false;\n');
    await expect(saveLabDraft(imports, workspace, workspace, commit)).rejects.toBeInstanceOf(LabLibraryChanged);
    expect(received.length).toBe(2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 25_000);
