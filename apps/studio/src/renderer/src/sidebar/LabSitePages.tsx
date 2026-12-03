import { useEffect, useState } from 'react';
import { isBrowserNode, type LabSitePage } from '@studio/events';
import { t } from '@studio/i18n';
import { studio } from '../bridge.js';
import { useCanvasStore } from '../canvas/store.js';
import { useWorkspaceStore } from '../workspace/store.js';
import './sidebar.css';

function localUrl(raw: string): URL | undefined {
  const url = URL.parse(raw);
  return url && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ? url : undefined;
}

export function LabSitePages(): React.JSX.Element | null {
  const workspace = useWorkspaceStore((state) => state.workspace?.workspacePath);
  const frame = useCanvasStore((state) => Object.values(state.doc?.nodes ?? {}).find((node) =>
    isBrowserNode(node) && localUrl(node.content.homeUrl) !== undefined));
  const hasFrame = frame !== undefined;
  const [list, setList] = useState<{ workspace: string; pages: LabSitePage[] }>();
  const commitAddress = useCanvasStore((state) => state.commitAddress);

  useEffect(() => {
    if (!workspace || !hasFrame) return;
    let active = true;
    void Promise.resolve().then(() => studio().labSitePages()).then((pages) => {
      if (active && Array.isArray(pages)) setList({ workspace, pages });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [workspace, hasFrame]);

  if (!frame || !isBrowserNode(frame) || !list || list.workspace !== workspace || !list.pages.length) return null;
  const url = localUrl(frame.content.homeUrl);
  if (!url) return null;
  return <section className="lab-site-pages" aria-label={t('lab.sitePages')}>
    <span>{t('lab.sitePages')}</span>
    <div>
      {list.pages.map((page) => {
        const target = URL.parse(page.path, url.origin);
        if (!target || target.origin !== url.origin) return null;
        const current = target.pathname === url.pathname && target.search === url.search;
        return <button key={page.path} type="button" aria-current={current ? 'page' : undefined}
          onClick={() => commitAddress(frame.id, target.href)}>{page.name}</button>;
      })}
    </div>
  </section>;
}
