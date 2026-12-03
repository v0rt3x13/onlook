import { parse, type DefaultTreeAdapterMap } from 'parse5';
import type { LabPin, LabSitePage } from '@studio/events';
import { sameLabPin } from './api.js';

type Element = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['node'];

export class LabSiteUnavailable extends Error {}

export interface LabSite {
  html: string;
  imports: Record<string, string>;
  pages: LabSitePage[];
}

function elements(node: Node): Element[] {
  const children = 'childNodes' in node ? node.childNodes.flatMap(elements) : [];
  return 'tagName' in node ? [node, ...children] : children;
}

const attr = (node: Element, name: string): string | undefined => node.attrs.find((item) => item.name === name)?.value;
const body = (node: Element | undefined): string => node?.childNodes.map((child) => 'value' in child ? child.value : '').join('') ?? '';
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const scriptJson = (value: unknown): string => JSON.stringify(value).replace(/</g, '\\u003c');

function assetPath(value: unknown): value is string {
  return typeof value === 'string' && /^\/_sf\/(?:p|sdk|host)\/[a-zA-Z0-9_./-]+(?:\?v=[a-zA-Z0-9_-]+)?$/.test(value)
    && !value.split('/').includes('..');
}

function pageRoutes(nav: unknown, title: string): LabSitePage[] {
  const found = new Map<string, string>([['/', title || '/']]);
  if (nav && typeof nav === 'object') {
    for (const key of ['main', 'header', 'footer']) {
      const links: unknown = Reflect.get(nav, key);
      if (!Array.isArray(links)) continue;
      for (const link of links) {
        const path: unknown = link?.path;
        const name: unknown = link?.name;
        if (typeof path === 'string' && /^\/(?!\/)[^\\\u0000-\u0020]*$/.test(path) && !found.has(path)) {
          found.set(path, typeof name === 'string' && name.trim() ? name : path);
        }
      }
    }
  }
  return [...found].map(([path, name]) => ({ path, name }));
}

interface SiteBoot {
  format: string;
  context?: {
    project?: string;
    revision?: string;
    template?: Pick<LabPin, 'package' | 'version'>;
    composition?: { root?: LabPin };
    page?: Record<string, unknown> | null;
  };
  browser?: Record<string, string>;
  parts?: Record<string, string>;
}

export async function readLabSite(origin: string, projectId: number, pin: LabPin, revision?: string): Promise<LabSite> {
  try {
    const response = await fetch(origin, { redirect: 'error', signal: AbortSignal.timeout(25_000), headers: { Accept: 'text/html' } });
    if (!response.ok) throw new LabSiteUnavailable();
    return labSiteDocument(await response.text(), projectId, pin, revision);
  } catch (error) {
    throw new LabSiteUnavailable('Could not read the public site composition', { cause: error });
  }
}

export function labSiteDocument(html: string, projectId: number, pin: LabPin, revision?: string): LabSite {
  const nodes = elements(parse(html));
  const scripts = nodes.filter((node) => node.tagName === 'script');
  const bootstrap = scripts.find((node) => attr(node, 'id') === 'sf-boot' && attr(node, 'type') === 'application/json');
  const importMap = scripts.find((node) => attr(node, 'type') === 'importmap');
  const bootModule = scripts.map((node) => attr(node, 'src')).find((src) => src?.startsWith('/_sf/host/boot.js'));
  if (!bootstrap || !importMap || !assetPath(bootModule)) throw new LabSiteUnavailable();
  const boot = JSON.parse(body(bootstrap)) as SiteBoot;
  const context = boot.context;
  // Host adds theme and statics digests to the active assignment revision.
  if (boot.format !== 'sf-boot@2' || context?.project !== String(projectId) || (revision && revision.split('.')[0] !== context.revision?.split('.')[0])
    || context.template?.package !== pin.package || context.template?.version !== pin.version
    || !sameLabPin(context.composition?.root, pin) || !boot.browser?.[pin.digest]
    || !Object.values(boot.browser).every(assetPath) || (boot.parts && !Object.values(boot.parts).every(assetPath))) {
    throw new LabSiteUnavailable();
  }
  const imports = (JSON.parse(body(importMap)) as { imports: Record<string, string> }).imports;
  if (!imports?.react || !Object.values(imports).every(assetPath)) throw new LabSiteUnavailable();
  // Host keeps the assigned composition and its loaders. Substitute only the template's visual module.
  const browser = { ...boot.browser, [pin.digest]: '/.lab-preview/site-entry.js' };
  const page = context.page && { ...context.page, userHash: '' };
  const localBoot = {
    format: boot.format, context: { ...context, page }, browser, parts: boot.parts, ssr: false,
    operations: [], transport: { endpoint: '/.lab-preview/operation/', csrf: '' },
  };
  const document = nodes.find((node) => node.tagName === 'html')!;
  const locale = attr(document, 'lang') ?? 'ru';
  const title = body(nodes.find((node) => node.tagName === 'title'));
  const rootStyles = '/_sf/p/' + pin.digest.slice(7) + '/';
  const styles = nodes.filter((node) => node.tagName === 'link' && attr(node, 'rel') === 'stylesheet')
    .map((node) => attr(node, 'href')).filter(assetPath).filter((href) => !href.startsWith(rootStyles));
  const fonts = body(nodes.find((node) => node.tagName === 'style' && attr(node, 'data-sf-theme-fonts') !== undefined));
  return {
    imports,
    pages: pageRoutes(context.page?.nav, title),
    html: `<!doctype html><html lang="${escape(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
${styles.map((href) => `<link rel="stylesheet" href="${escape(href)}">`).join('\n')}
${fonts ? `<style data-sf-theme-fonts>${fonts}</style>` : ''}
<script type="importmap">${scriptJson({ imports })}</script>
</head><body><div id="sf-root"></div>
<script type="application/json" id="sf-boot">${scriptJson(localBoot)}</script>
<script>
const node = document.getElementById('sf-boot');
const boot = JSON.parse(node.textContent);
if (boot.context.route?.path !== location.pathname || location.search) {
  boot.context.route = {path: location.pathname, query: Object.fromEntries(new URLSearchParams(location.search))};
  boot.context.page = null;
  node.textContent = JSON.stringify(boot);
}
document.documentElement.dataset.sfDevice = matchMedia('(max-width: 767px)').matches ? 'phone' : 'desktop';
</script>
<script type="module" src="${escape(bootModule)}" data-vite-ignore></script>
</body></html>\n`,
  };
}
