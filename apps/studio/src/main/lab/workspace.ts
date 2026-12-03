import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { LabKind, LabSitePage, ProjectSetupDefinition } from '@studio/events';
import { runGit, worktreeGitConfig } from '../env/git.js';
import { initializeRepository } from '../workspace/git.js';
import type { LabProjectFiles } from './api.js';
import type { LabSite } from './site.js';

const LEGACY_SDK = 'smartofood-storefront-sdk-0.2.0-legacy.137.tgz';
const FLEX_SDK = 'smartofood-storefront-sdk-0.2.0-legacy.153.tgz';
const CURRENT_SDK = 'smartofood-storefront-sdk-0.2.0-legacy.187.tgz';
export const BLOCK_HOST = {
  id: 'tpl-d909b587-2715-4b69-a910-e0d9bad2002e',
  revision: '022f24e1f43228b04bb7fe68f56e1276b8c69a81',
};
export const STANDARD_HOST = {
  id: 'tpl-ee3f3810-b1ee-4484-9ce2-aea8f1acdb46',
  revision: '20b52ed135d76e7e0f95c8b0d946e5a5063fd3a5',
};
export class LabUnsupported extends Error {}
export class LabPreviewMissing extends Error {}

type Edition = { name: string; parts: string[] };
type BlockEdition = { name: string; part: string };
interface Manifest { entry: string; styles: string[]; slot?: string; sdkRange?: string }
type SourceManifest = Partial<Manifest> & { name?: string; library?: string | Edition | Edition[] | BlockEdition };

function sourceManifest(project: LabProjectFiles): SourceManifest {
  return JSON.parse(project.files['storefront.json'] ?? '{}') as SourceManifest;
}

/** Lab releases name an edition and the exact list of parts. Recreate that source tree in the local copy. */
export async function expandLabTemplate(project: LabProjectFiles, readEdition: (name: string) => Promise<LabProjectFiles>): Promise<LabProjectFiles> {
  const library = sourceManifest(project).library;
  if (!library || typeof library === 'string') return project;
  const editions = Array.isArray(library) ? library : [library];
  const files = { ...project.files };
  for (const edition of editions) {
    if (!Array.isArray((edition as Edition).parts)) throw new LabUnsupported();
    const parts = new Set((edition as Edition).parts);
    const source = await readEdition(edition.name);
    for (const [path, content] of Object.entries(source.files)) {
      if (path === 'library.json' || (path.startsWith('src/parts/') && !parts.has(path.split('/')[2]!))) continue;
      if (files[path] !== undefined && files[path] !== content) throw new LabUnsupported();
      files[path] = content;
    }
  }
  return { ...project, files };
}

export async function expandLabBlock(project: LabProjectFiles, readEdition: (name: string) => Promise<LabProjectFiles>): Promise<LabProjectFiles> {
  const manifest = sourceManifest(project);
  const library = manifest.library;
  if (!library || typeof library === 'string' || Array.isArray(library) || !('part' in library)) return project;
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(library.part)) throw new LabUnsupported();
  const folder = `src/parts/${library.part}/`;
  const edition = await readEdition(library.name);
  const part = JSON.parse(edition.files[folder + 'part.json'] ?? '{}') as Partial<Manifest> & { commonStyles?: string[] };
  if (typeof part.entry !== 'string' || typeof part.slot !== 'string') throw new LabUnsupported();
  const files = Object.fromEntries(Object.entries(edition.files).filter(([path]) =>
    path !== 'library.json' && (!path.startsWith('src/parts/') || path.startsWith(folder))));
  return {
    ...project,
    files: { ...files, ...project.files, 'storefront.json': JSON.stringify({
      ...manifest, entry: folder + part.entry, slot: part.slot, sdkRange: manifest.sdkRange ?? '^0.2.0-legacy.187',
      styles: [...(part.commonStyles ?? []), ...(part.styles ?? []).map((file) => folder + file)],
    }) },
  };
}

export function hasLabPreview(path: string): boolean {
  return existsSync(join(path, LEGACY_SDK));
}

export function labProjectSetup(imports: string, sourcePath: string): ProjectSetupDefinition | undefined {
  const project = relative(imports, sourcePath);
  if (!/^[a-z0-9][a-z0-9-]+$/i.test(project) || !existsSync(join(sourcePath, '.lab-preview', 'config.js'))) return undefined;
  return {
    prepare: '',
    install: {
      script: 'npm install --ignore-scripts --no-audit --no-fund --package-lock=false',
      inputs: ['package.json'],
      outputs: ['node_modules'],
    },
    servers: [{ id: 'lab-preview', cwd: '.', start: 'npm run dev -- --port "$PORT" --strictPort', port: 4173 }],
  };
}

export async function readLabSitePages(imports: string, source: string): Promise<LabSitePage[]> {
  if (!labProjectSetup(imports, source)) return [];
  try {
    return JSON.parse(await readFile(join(source, '.lab-preview', 'routes.json'), 'utf8')) as LabSitePage[];
  } catch {
    return [];
  }
}

export function labSourcePath(path: string): string {
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[<>:"\\|?*\x00-\x1f]|[ .]$/.test(part)
    || /^(?:(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)|\.git(?:$|attributes$|modules$)|\.env(?:$|\.))/i.test(part))) {
    throw new LabUnsupported();
  }
  return parts.join('/');
}

function manifest(project: LabProjectFiles, kind: LabKind): Manifest {
  const value = sourceManifest(project);
  if (typeof value.entry !== 'string' || (kind === 'widget' && typeof value.slot !== 'string')) throw new LabUnsupported();
  return { entry: labSourcePath(value.entry), styles: (value.styles ?? []).map(labSourcePath), slot: value.slot, sdkRange: value.sdkRange };
}

async function writeTree(destination: string, files: Record<string, string>): Promise<void> {
  const written = new Set<string>();
  for (const [encodedPath, content] of Object.entries(files)) {
    const binary = encodedPath.endsWith('.base64');
    const name = labSourcePath(binary ? encodedPath.slice(0, -7) : encodedPath);
    if (written.has(name.toLowerCase())) throw new LabUnsupported();
    written.add(name.toLowerCase());
    const file = join(destination, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, binary ? Buffer.from(content, 'base64') : content, { flag: 'wx' });
  }
}

const VITE = `import {defineConfig} from 'vite';
import {posix} from 'node:path';
import {projectOrigin, siteImports} from './.lab-preview/config.js';

const publicReads = new Set([
  '/banners', '/combos', '/combos/details', '/feed', '/location', '/menu', '/nav', '/offers',
  '/pages', '/places-with-cities', '/products', '/products/details', '/settings',
]);

const siteAsset = new RegExp('^/_sf/(?:(?:p|sdk)/[0-9a-f]{64}/[a-zA-Z0-9_./-]+|host/[a-zA-Z0-9_.-]+[.]js)$');
const composed = Object.keys(siteImports).length > 0;

async function siteFile(request, response, url) {
  const source = new URL(projectOrigin);
  source.pathname = url.pathname;
  source.search = url.search;
  for (const timeout of [6_000, 10_000]) {
    try {
      const result = await fetch(source, {method: request.method, redirect: 'error', signal: AbortSignal.timeout(timeout)});
      if (result.status >= 500) {
        await result.body?.cancel();
        continue;
      }
      const body = Buffer.from(await result.arrayBuffer());
      const headers = {'Content-Type': result.headers.get('content-type') ?? 'application/octet-stream'};
      const cache = result.headers.get('cache-control');
      if (cache) headers['Cache-Control'] = cache;
      response.writeHead(result.status, headers);
      response.end(body);
      return;
    } catch {
      // The public host can reset an asset request while several pinned modules load.
    }
  }
  response.writeHead(502).end();
}

function json(response, status, data) {
  response.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
  response.end(JSON.stringify(data));
}

async function projectData(request, response) {
  const url = new URL(request.url, 'http://preview.invalid');
  const route = url.pathname.slice('/api/client/v1'.length);
  if (route === '/cart') return json(response, 200, null);
  if (route === '/cart/suggestions') return json(response, 200, {version: 2, items: []});
  if (route === '/popups/unseen') return json(response, 200, {unseen: null});
  if (!publicReads.has(route)) return json(response, 404, {error: 'NotAvailableInPreview'});
  const source = new URL(projectOrigin);
  source.pathname = url.pathname;
  source.search = url.search;
  try {
    const result = await fetch(source, {
      method: request.method, redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: {Accept: 'application/json'},
    });
    const type = result.headers.get('content-type');
    if (!type?.startsWith('application/json')) return json(response, 502, {error: 'ProjectDataUnavailable'});
    const body = Buffer.from(await result.arrayBuffer());
    response.writeHead(result.status, {'Content-Type': type, 'Cache-Control': 'no-store'});
    response.end(body);
  } catch {
    json(response, 502, {error: 'ProjectDataUnavailable'});
  }
}

export default defineConfig({
  esbuild: {jsx: 'automatic', ...(composed ? {jsxDev: false} : {})},
  server: {host: '127.0.0.1', preTransformRequests: !composed},
  optimizeDeps: {exclude: Object.keys(siteImports)},
  plugins: [{
    name: 'smartofood-lab',
    enforce: 'pre',
    resolveId(id) {
      if (Object.hasOwn(siteImports, id)) return {id: siteImports[id], external: true};
    },
    transform(css, id) {
      const sheet = id.replaceAll('\\\\', '/').match(/\\/(source|frame)\\/(.+)\\.css$/);
      if (!sheet) return;
      const prefix = '../'.repeat(posix.dirname(sheet[2]).split('/').filter(dir => dir !== '.').length);
      if (prefix) return css.replace(/url\\(\\s*(['"]?)assets\\//g, (_match, quote) => 'url(' + quote + prefix + 'assets/');
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? '/', 'http://preview.invalid');
        const asset = composed && siteAsset.test(url.pathname);
        if (!asset && !url.pathname.startsWith('/api/client/v1/')) return next();
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, {Allow: 'GET, HEAD'}).end();
          return;
        }
        if (asset) void siteFile(request, response, url);
        else void projectData(request, response);
      });
    },
  }],
});
`;

const COMMON = `import {createElement as h} from 'react';
import {createRoot} from 'react-dom/client';
import {createPageRuntime, PageBoundary} from '@smartofood/storefront-sdk/visual';
import {SlotProvider} from '@smartofood/storefront-sdk/template';
import {templateInput} from '@smartofood/storefront-sdk/template-entry/input.mjs';
`;

function entry(template: Manifest, block: Manifest | undefined, hasWaycupTheme: boolean): string {
  const modulePath = (root: string, path: string): string => JSON.stringify(`../${root}/${path}`);
  const templateRoot = block ? 'frame' : 'source';
  return [
    COMMON,
    `import * as template from ${modulePath(templateRoot, template.entry)};`,
    ...template.styles.map((path) => `import ${modulePath(templateRoot, path)};`),
    ...(block ? [
      `import {Visual as Block} from ${modulePath('source', block.entry)};`,
      ...block.styles.map((path) => `import ${modulePath('source', path)};`),
      `const slot = ${JSON.stringify(block.slot)};
const slots = {slotKeys: {[slot]: [slot]}, renderSlot: (key, {view, actions}) =>
  key === slot ? h(Block, {view, viewActions: actions, settings: {}, place: slot, data: {locale: 'ru'}}) : null};`,
    ] : ['const slots = {};']),
    hasWaycupTheme ? 'import theme from "./waycup.json";' : 'const theme = template.frame?.theme;',
    `const Visual = template.Visual ?? template.default?.render;
const runtime = createPageRuntime({document: null});
createRoot(document.querySelector('#root')).render(h(PageBoundary, {runtime},
  h(SlotProvider, {runtime: slots}, h(Visual, {input: templateInput({theme, ...slots}), ...slots}))));
`,
  ].join('\n');
}

function siteEntry(template: Manifest): string {
  return [
    `import {createElement as h} from 'react';
import {createPageRuntime, PageBoundary} from '@smartofood/storefront-sdk/visual';
import {SlotProvider} from '@smartofood/storefront-sdk/template';
import {templateInput} from '@smartofood/storefront-sdk/template-entry/input.mjs';
import * as template from ${JSON.stringify('../source/' + template.entry)};`,
    ...template.styles.map((path) => `import ${JSON.stringify('../source/' + path)};`),
    `export const abi = 'react@19.3.0';
const runtime = createPageRuntime({document: null});
let seeded = false;
export function Visual(props) {
  if (!seeded && props.data?.page?.path === location.pathname) {
    runtime.seed(props.data.page);
    seeded = true;
  }
  const Component = template.Visual ?? template.default?.render;
  const slots = {renderSlot: props.renderSlot, slots: props.slots, slotKeys: props.slotKeys, slotParts: props.slotParts};
  const input = templateInput({...props.data, settings: props.settings, ...slots});
  return h(PageBoundary, {runtime}, h(SlotProvider, {runtime: slots}, h(Component, {...props, input})));
}`,
  ].join('\n');
}

export async function makeLabWorkspace(options: {
  parent: string; resources: string; project: LabProjectFiles; projectOrigin: string; host?: LabProjectFiles; site?: LabSite;
}): Promise<string> {
  const { parent, resources, project, projectOrigin, host, site } = options;
  if (!hasLabPreview(resources)) throw new LabPreviewMissing();
  const template = manifest(host ?? project, 'template');
  const block = host && manifest(project, 'widget');
  const requiredSdk = (range: string | undefined): number => Number(range?.match(/legacy\.(\d+)/)?.[1] ?? 137);
  const minimum = Math.max(requiredSdk(template.sdkRange), requiredSdk(block?.sdkRange));
  if (minimum > 187) throw new LabUnsupported();
  const sdk = minimum > 153 ? CURRENT_SDK : minimum > 137 ? FLEX_SDK : LEGACY_SDK;
  if (!existsSync(join(resources, sdk))) throw new LabPreviewMissing();
  await mkdir(parent, { recursive: true });
  const name = sourceManifest(project).name;
  const stem = typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(name) ? name : 'lab-source';
  const path = await mkdtemp(join(parent, stem + '-'));
  try {
    await cp(resources, join(path, '.lab-preview'), {
      recursive: true, errorOnExist: true, force: false,
      filter: (file) => ['', sdk, 'waycup.json'].includes(relative(resources, file)),
    });
    await writeTree(join(path, 'source'), project.files);
    if (host) await writeTree(join(path, 'frame'), host.files);
    if (site) await writeFile(join(path, '.lab-preview', 'routes.json'), JSON.stringify(site.pages), { flag: 'wx' });
    const theme = (host ?? project).id === BLOCK_HOST.id && existsSync(join(resources, 'waycup.json'));
    await Promise.all([
      writeFile(join(path, 'index.html'), site?.html ?? '<!doctype html><html lang="ru"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Smartofood Lab</title><div id="root"></div><script type="module" src="/.lab-preview/main.js"></script></html>\n'),
      writeFile(join(path, '.lab-preview', site ? 'site-entry.js' : 'main.js'), site ? siteEntry(template) : entry(template, block, theme), { flag: 'wx' }),
      writeFile(join(path, '.lab-preview', 'config.js'),
        `export const projectOrigin = ${JSON.stringify(projectOrigin)};\nexport const siteImports = ${JSON.stringify(site?.imports ?? {})};\n`, { flag: 'wx' }),
      writeFile(join(path, 'vite.config.mjs'), VITE),
      writeFile(join(path, '.gitignore'), 'node_modules/\ndist/\n'),
      writeFile(join(path, 'package.json'), JSON.stringify({
        name: 'smartofood-lab-preview', private: true, type: 'module',
        scripts: { dev: 'vite --host 127.0.0.1', build: 'vite build' },
        dependencies: { '@smartofood/storefront-sdk': `file:.lab-preview/${sdk}`, react: '19.3.0', 'react-dom': '19.3.0' },
        devDependencies: { vite: '7.3.1' },
      }, null, 2) + '\n'),
    ]);
    const config = [...worktreeGitConfig(path), 'init.templateDir=', 'commit.gpgSign=false', 'user.name=Smartofood Lab', 'user.email=lab@localhost'];
    const run = (cwd: string, args: string[]) => runGit(cwd, args, { config, timeoutMs: 30_000 });
    if (!(await initializeRepository(path, run)).ok) throw new Error('Could not initialize the Lab workspace');
    for (const args of [['config', '--local', 'core.autocrlf', 'false'], ['add', '--all'], ['commit', '-m', 'Import Smartofood Lab source']]) {
      if (!(await run(path, args)).ok) throw new Error('Could not initialize the Lab workspace');
    }
    return path;
  } catch (error) {
    await rm(path, { recursive: true, force: true });
    throw error;
  }
}
