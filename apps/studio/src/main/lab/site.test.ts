import { expect, test } from 'bun:test';
import { labSiteDocument, LabSiteUnavailable } from './site.js';

test('uses the pinned published composition and substitutes only the editable root', () => {
  const pin = { package: 'storefront-standard', version: '1.0.24', digest: 'sha256:' + 'a'.repeat(64) };
  const root = '/_sf/p/' + 'a'.repeat(64) + '/';
  const block = '/_sf/p/' + 'b'.repeat(64) + '/';
  const react = '/_sf/host/react.js?v=abcd';
  const boot = {
    format: 'sf-boot@2',
    context: {
      project: '100012', revision: '690.settings-and-theme', template: { package: pin.package, version: pin.version },
      composition: { root: { ...pin, slots: { header: [{ package: 'site-header' }] } } },
      settings: { menuColumns: 4 }, theme: { mode: 'dark', tokens: { brand: '#c80523' } },
      page: { userHash: 'published-guest', nav: { main: [{ path: '/menu', name: 'Menu' }, { path: '//elsewhere.test/skip' }] } },
    },
    browser: { [pin.digest]: root + 'browser.js', ['sha256:' + 'b'.repeat(64)]: block + 'visual.js' },
    operations: ['orders.place'], transport: { csrf: 'published-csrf' },
  };
  const source = `<html><title>100012</title><link rel="stylesheet" href="${root}template.css">
<link rel="stylesheet" href="${block}part.css"><style data-sf-theme-fonts>@font-face { font-family: Fixture; }</style>
<script type="importmap">${JSON.stringify({ imports: { react } })}</script>
<script type="application/json" id="sf-boot">${JSON.stringify(boot)}</script>
<script type="module" src="/_sf/host/boot.js?v=abcd"></script></html>`;
  const site = labSiteDocument(source, 100012, pin, '690');
  const localBoot = JSON.parse(site.html.match(/id="sf-boot">([^<]+)<\/script>/)![1]!);
  expect(site.pages).toEqual([{ path: '/', name: '100012' }, { path: '/menu', name: 'Menu' }]);
  expect(site.imports).toEqual({ react });
  expect(localBoot.context.theme).toEqual(boot.context.theme);
  expect(localBoot.context.settings).toEqual(boot.context.settings);
  expect(localBoot.context.composition).toEqual(boot.context.composition);
  expect(localBoot.browser[pin.digest]).toBe('/.lab-preview/site-entry.js');
  expect(localBoot.browser['sha256:' + 'b'.repeat(64)]).toBe(block + 'visual.js');
  expect(site.html).toContain(block + 'part.css');
  expect(site.html).toContain('@font-face');
  expect(site.html).not.toContain(root + 'template.css');
  expect(site.html).not.toContain('published-csrf');
  expect(site.html).not.toContain('published-guest');
  expect(localBoot.operations).toEqual([]);
  expect(() => labSiteDocument(source, 100012, { ...pin, digest: 'sha256:' + '0'.repeat(64) }, '690')).toThrow(LabSiteUnavailable);
  expect(() => labSiteDocument(source, 100012, pin, '691')).toThrow(LabSiteUnavailable);
});
