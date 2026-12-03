import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeLabWorkspace } from './workspace.js';

test('a Lab import commits its source on the local main branch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'onlook-lab-import-'));
  try {
    const resources = join(root, 'resources');
    await mkdir(join(resources, 'demo'), { recursive: true });
    await Promise.all(['demo.mjs', 'demo/menu.json', 'demo/product.json', 'demo/settings.json',
      'smartofood-storefront-sdk-0.2.0-legacy.137.tgz'].map((file) => writeFile(join(resources, file), '')));
    const workspace = await makeLabWorkspace({
      parent: join(root, 'imports'), resources, projectOrigin: 'https://100012.smarto.food',
      project: {
        id: 'tpl-11111111-1111-4111-8111-111111111111', name: 'Lab fixture', revision: '1'.repeat(40),
        files: {
          'storefront.json': JSON.stringify({ name: 'lab-fixture', entry: 'src/entry.js' }),
          'src/entry.js': 'export const Visual = () => null;',
        },
      },
    });
    expect((await readFile(join(workspace, '.git', 'HEAD'), 'utf8')).trim()).toBe('ref: refs/heads/main');
    expect((await readFile(join(workspace, '.git', 'refs', 'heads', 'main'), 'utf8')).trim()).toMatch(/^[a-f0-9]{40,64}$/);
    expect(await readdir(join(workspace, '.lab-preview'))).not.toContain('demo');
    expect(await readFile(join(workspace, '.lab-preview', 'config.js'), 'utf8')).toContain('export const projectOrigin = "https://100012.smarto.food";');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
