import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export const FLEX_ORIGIN = 'https://flex.smartofood.ru';
// Flex's consent page expects the base resource. The scope asks for Lab and the transport uses its restricted view.
const FLEX_MCP_RESOURCE = `${FLEX_ORIGIN}/mcp`;
export const LAB_MCP = `${FLEX_MCP_RESOURCE}?tools=lab`;

export class LabLoginRequired extends Error {}

export interface LabSession {
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
}

async function token(clientId: string, fields: Record<string, string>): Promise<LabSession> {
  const response = await fetch(`${FLEX_ORIGIN}/oauth/token`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    body: new URLSearchParams({ client_id: clientId, ...fields }),
  });
  if ([400, 401, 403].includes(response.status)) throw new LabLoginRequired();
  if (!response.ok) throw new Error('Lab token exchange failed');
  const value = await response.json() as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (typeof value.access_token !== 'string' || value.access_token.length === 0) throw new Error('Lab returned no token');
  return {
    clientId, accessToken: value.access_token, refreshToken: value.refresh_token,
    expiresAt: typeof value.expires_in === 'number' ? Date.now() + value.expires_in * 1_000 : Number.MAX_SAFE_INTEGER,
  };
}

export function renewLabSession(session: LabSession): Promise<LabSession> {
  if (!session.refreshToken) throw new LabLoginRequired();
  return token(session.clientId, { grant_type: 'refresh_token', refresh_token: session.refreshToken });
}

/** The browser returns a one-time code to the local app. Only the main process can trade it for a Lab token. */
export async function connectLab(open: (url: string) => Promise<void>, cancel: AbortSignal): Promise<LabSession> {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(600_000)]);
  signal.throwIfAborted();
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let accept!: (code: string) => void;
  let refuse!: (error: unknown) => void;
  const result = new Promise<string>((resolve, reject) => { accept = resolve; refuse = reject; });
  void result.catch(() => {});
  const server = createServer((request, response) => {
    const url = URL.parse(request.url ?? '/', 'http://127.0.0.1');
    const code = url?.searchParams.get('code');
    const denied = url?.searchParams.get('error');
    const valid = request.method === 'GET' && request.headers.host === callbackHost
      && url?.pathname === '/oauth/callback' && url.searchParams.get('state') === state;
    response.writeHead(valid && (code || denied) ? 200 : 400, {
      'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    });
    response.end(valid && code ? 'Return to Onlook to finish connecting Smartofood Lab.'
      : 'Smartofood Lab sign-in did not finish. You can return to Onlook.');
    if (valid && code) accept(code);
    if (valid && denied) refuse(new LabLoginRequired());
  });
  let callback = '';
  let callbackHost = '';
  const abort = (): void => refuse(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    callbackHost = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    callback = `http://${callbackHost}/oauth/callback`;
    const registered = await fetch(`${FLEX_ORIGIN}/oauth/register`, {
      method: 'POST', redirect: 'error', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: 'Onlook for Smartofood Lab', redirect_uris: [callback] }),
    });
    if (!registered.ok) throw new Error('Lab did not register the OAuth client');
    const { client_id: clientId } = await registered.json() as { client_id?: string };
    if (typeof clientId !== 'string' || clientId.length === 0) throw new Error('Lab returned no OAuth client');
    const authorize = new URL('/oauth/authorize', FLEX_ORIGIN);
    authorize.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: callback, resource: FLEX_MCP_RESOURCE, scope: 'lab',
      code_challenge_method: 'S256', code_challenge: challenge, state,
    }).toString();
    signal.throwIfAborted();
    await open(authorize.href);
    const code = await result;
    signal.throwIfAborted();
    return await token(clientId, {
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback, resource: FLEX_MCP_RESOURCE,
    });
  } finally {
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}
