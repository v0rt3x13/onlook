import { expect, spyOn, test } from 'bun:test';
import { connectLab, LAB_MCP } from './oauth.js';

test('Flex consent and code exchange use the base MCP resource while requesting Lab access', async () => {
  const origin = 'https://flex.smartofood.ru';
  const localFetch = globalThis.fetch;
  const fetchFixture = async (...[url, options]: Parameters<typeof fetch>): Promise<Response> => {
    if (url === origin + '/oauth/register') return Response.json({ client_id: 'test-client' });
    expect(url).toBe(origin + '/oauth/token');
    expect(options?.body).toBeInstanceOf(URLSearchParams);
    const form = options!.body as URLSearchParams;
    expect(form.get('resource')).toBe(origin + '/mcp');
    expect(form.get('code')).toBe('test-code');
    return Response.json({ access_token: 'test-session' });
  };
  const mockFetch = spyOn(globalThis, 'fetch').mockImplementation(Object.assign(fetchFixture, { preconnect: localFetch.preconnect }));
  try {
    const session = await connectLab(async (url) => {
      const authorize = new URL(url);
      expect(authorize.origin + authorize.pathname).toBe(origin + '/oauth/authorize');
      expect(authorize.searchParams.get('resource')).toBe(origin + '/mcp');
      expect(authorize.searchParams.get('scope')).toBe('lab');
      const callback = new URL(authorize.searchParams.get('redirect_uri')!);
      callback.searchParams.set('code', 'test-code');
      callback.searchParams.set('state', authorize.searchParams.get('state')!);
      expect((await localFetch(callback)).status).toBe(200);
    }, new AbortController().signal);
    expect(session.accessToken).toBe('test-session');
    expect(LAB_MCP).toBe(origin + '/mcp?tools=lab');
  } finally {
    mockFetch.mockRestore();
  }
});
