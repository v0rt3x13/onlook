import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { runGit, worktreeGitConfig } from '../env/git.js';
import { writeAtomicFileAsync } from '../fs-atomic.js';
import { workspaceHash } from '../lib/canonical-path.js';
import type { LabProjectFiles } from './api.js';
import { labSourcePath, LabUnsupported } from './workspace.js';

type LabFiles = Record<string, { key: string; hash: string }>;
interface LabDraft {
  id: string;
  name: string;
  projectId: number;
  revision: string;
  files: LabFiles;
  library: LabFiles;
}

export interface LabPatch {
  id: string;
  projectId: number;
  revision: string;
  put?: Record<string, string>;
  delete?: string[];
}

export class LabLibraryChanged extends Error {}

function hash(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function indexFiles(files: Record<string, string>): LabFiles {
  const index: LabFiles = Object.create(null);
  for (const [key, value] of Object.entries(files)) {
    const binary = key.endsWith('.base64');
    const path = labSourcePath(binary ? key.slice(0, -7) : key);
    index[path] = { key, hash: hash(Buffer.from(value, binary ? 'base64' : 'utf8')) };
  }
  return index;
}

function linkPath(imports: string, origin: string): string | undefined {
  const folder = relative(imports, origin);
  if (!/^[a-z0-9][a-z0-9-]+$/i.test(folder)) return undefined;
  return join(imports, '.links', folder + '.json');
}

export async function registerLabDraft(imports: string, origin: string, projectId: number, draft: LabProjectFiles, preview: LabProjectFiles): Promise<void> {
  const link = linkPath(imports, origin);
  if (!link) throw new LabUnsupported();
  const files = indexFiles(draft.files);
  const library = indexFiles(Object.fromEntries(Object.entries(preview.files).filter(([key]) => !Object.hasOwn(draft.files, key))));
  const data: LabDraft = { id: draft.id, name: draft.name, projectId, revision: draft.revision, files, library };
  await writeAtomicFileAsync(link, JSON.stringify(data));
}

async function load(path: string): Promise<LabDraft | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as LabDraft;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

export async function labDraftTarget(imports: string, origin: string): Promise<{ projectId: number; name: string } | undefined> {
  const link = linkPath(imports, origin);
  const draft = link && await load(link);
  return draft ? { projectId: draft.projectId, name: draft.name } : undefined;
}

async function checkedSource(root: string, path: string, base: string): Promise<Buffer | undefined> {
  const file = join(base, labSourcePath(path));
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  });
  if (!info) return undefined;
  if (!info.isFile() || info.size > 16_000_000) throw new LabUnsupported();
  const resolved = await realpath(file);
  const within = relative(root, resolved);
  if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within) || relative(file, resolved) !== '') throw new LabUnsupported();
  return readFile(resolved);
}

const saving = new Set<string>();

export async function saveLabDraft(
  imports: string, origin: string, root: string, patch: (request: LabPatch) => Promise<{ id: string; revision: string }>,
): Promise<'unlinked' | 'unchanged' | 'saved' | 'busy'> {
  const link = linkPath(imports, origin);
  if (!link) return 'unlinked';
  const progress = join(imports, '.links', 'worktrees', basename(link, '.json'), workspaceHash(root) + '.json');
  if (saving.has(progress)) return 'busy';
  saving.add(progress);
  try {
    const draft = await load(progress) ?? await load(link);
    if (!draft) return 'unlinked';
    const worktree = await realpath(root);
    const source = join(worktree, 'source');
    if (!(await lstat(source)).isDirectory()) throw new LabUnsupported();
    const list = await runGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'source/'], {
      config: worktreeGitConfig(root), timeoutMs: 15_000, maxBuffer: 2_000_000,
    });
    if (!list.ok) throw new Error('Could not list Lab source files');
    const candidates = new Set(list.out.split('\0').filter((path) => path.startsWith('source/')).map((path) => path.slice(7)));
    const put: Record<string, string> = Object.create(null);
    const files: LabFiles = Object.create(null);
    for (const path of new Set([...Object.keys(draft.files), ...Object.keys(draft.library), ...candidates])) {
      const saved = Object.hasOwn(draft.files, path) ? draft.files[path] : undefined;
      const library = Object.hasOwn(draft.library, path) ? draft.library[path] : undefined;
      const bytes = await checkedSource(worktree, path, source);
      const digest = bytes && hash(bytes);
      if (library) {
        if (digest !== library.hash) throw new LabLibraryChanged();
      } else if (bytes && digest) {
        const text = bytes.toString('utf8');
        const binary = saved?.key.endsWith('.base64') || bytes.includes(0) || !Buffer.from(text).equals(bytes);
        const key = binary ? path + '.base64' : path;
        if ((saved && key !== saved.key) || path.endsWith('.base64')) throw new LabUnsupported();
        files[path] = { key, hash: digest };
        if (digest !== saved?.hash) put[key] = binary ? bytes.toString('base64') : text;
      }
    }
    const removed = Object.keys(draft.files).filter((path) => !Object.hasOwn(files, path)).map((path) => draft.files[path]!.key);
    if (removed.length === 0 && Object.keys(put).length === 0) return 'unchanged';
    const { id, revision, projectId } = draft;
    const result = await patch({ id, revision, projectId, ...(Object.keys(put).length > 0 ? { put } : {}), ...(removed.length > 0 ? { delete: removed } : {}) });
    if (result.id !== id || !/^[0-9a-f]{40}$/.test(result.revision)) throw new Error('Lab did not confirm the new revision');
    await writeAtomicFileAsync(progress, JSON.stringify({ ...draft, revision: result.revision, files }));
    return 'saved';
  } finally {
    saving.delete(progress);
  }
}
