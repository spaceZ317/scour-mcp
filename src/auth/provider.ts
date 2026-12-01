import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Response } from 'express';

import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthorizationParams, OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js';
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidTokenError
} from '@modelcontextprotocol/sdk/server/auth/errors.js';

/**
 * A complete OAuth 2.1 authorization server for the mock platform:
 * authorization code flow with PKCE, dynamic client registration, refresh
 * token rotation and revocation. That combination is what Claude and ChatGPT
 * drive when a user adds a remote MCP server, so it has to be real even while
 * the catalog behind it is mocked.
 *
 * What is deliberately fake is only the identity step: the login form accepts
 * any email and no password, and the email becomes the user id that projects
 * hang off. Swapping it for the platform's own login or an upstream IdP is a
 * change to `authorize` and `completeAuthorization` and nothing else.
 *
 * Storage is in memory. For production this is Redis or Postgres; the shape
 * below is already the shape those tables would have.
 */

interface PendingAuthorization {
  id: string;
  clientId: string;
  redirectUri: string;
  state: string | undefined;
  scopes: string[];
  codeChallenge: string;
  resource: string | undefined;
  created_at: number;
}

interface IssuedCode {
  clientId: string;
  userId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge: string;
  resource: string | undefined;
  expires_at: number;
}

interface IssuedToken {
  clientId: string;
  userId: string;
  scopes: string[];
  resource: string | undefined;
  expires_at: number;
}

const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_S = 60 * 60;
const PENDING_TTL_MS = 10 * 60 * 1000;

function token(): string {
  return randomBytes(32).toString('base64url');
}

class InMemoryClientsStore implements OAuthRegisteredClientsStore {
  private readonly clients = new Map<string, OAuthClientInformationFull>();

  getClient(clientId: string): OAuthClientInformationFull | undefined {
    return this.clients.get(clientId);
  }

  registerClient(client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>): OAuthClientInformationFull {
    const full: OAuthClientInformationFull = {
      ...client,
      client_id: `client_${randomUUID()}`,
      client_id_issued_at: Math.floor(Date.now() / 1000)
    };
    this.clients.set(full.client_id, full);
    return full;
  }

  /** Used by the readiness endpoint to report whether any client has registered. */
  count(): number {
    return this.clients.size;
  }
}

export class DemoOAuthProvider implements OAuthServerProvider {
  readonly clientsStore = new InMemoryClientsStore();

  private readonly pending = new Map<string, PendingAuthorization>();
  private readonly codes = new Map<string, IssuedCode>();
  private readonly accessTokens = new Map<string, IssuedToken>();
  private readonly refreshTokens = new Map<string, IssuedToken>();

  constructor(private readonly publicUrl: string) {}

  /**
   * Renders the login step. The authorize endpoint must eventually redirect to
   * the client's redirect_uri with a code, so this stores the request and hands
   * the user a form that posts back to /oauth/approve to finish it.
   */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.sweep();

    const pending: PendingAuthorization = {
      id: randomUUID(),
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      state: params.state,
      scopes: params.scopes ?? ['catalog:read'],
      codeChallenge: params.codeChallenge,
      resource: params.resource?.toString(),
      created_at: Date.now()
    };
    this.pending.set(pending.id, pending);

    const clientLabel = escapeHtml(client.client_name ?? client.client_id);
    const scopeList = pending.scopes.map(s => `<li><code>${escapeHtml(s)}</code></li>`).join('');

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in — Scour (demo)</title>
  <style>
    :root { color-scheme: light dark; }
    body { font: 16px/1.5 ui-sans-serif, system-ui, -apple-system, sans-serif; max-width: 30rem; margin: 10vh auto; padding: 0 1.5rem; }
    h1 { font-size: 1.25rem; margin-bottom: .25rem; }
    .muted { color: #6b7280; font-size: .9rem; }
    .notice { border: 1px solid #f59e0b; background: #fffbeb; color: #78350f; padding: .75rem 1rem; border-radius: .5rem; margin: 1.5rem 0; font-size: .9rem; }
    label { display: block; margin: 1.25rem 0 .35rem; font-weight: 600; font-size: .9rem; }
    input { width: 100%; padding: .6rem .7rem; border: 1px solid #d1d5db; border-radius: .4rem; font-size: 1rem; }
    button { margin-top: 1.5rem; width: 100%; padding: .7rem; border: 0; border-radius: .4rem; background: #111827; color: #fff; font-size: 1rem; cursor: pointer; }
    ul { margin: .4rem 0 0 1.2rem; padding: 0; font-size: .9rem; }
    @media (prefers-color-scheme: dark) {
      .notice { background: #2a1f06; border-color: #a16207; color: #fde68a; }
      input { background: #111827; color: #e5e7eb; border-color: #374151; }
      button { background: #e5e7eb; color: #111827; }
    }
  </style>
</head>
<body>
  <h1>Authorize ${clientLabel}</h1>
  <p class="muted">${clientLabel} is asking to use your Scour account.</p>

  <div class="notice">
    <strong>Demo authorization server.</strong> Any email is accepted and no password is checked.
    The email becomes the account your projects are saved under, so use the same one to come back to them.
  </div>

  <p class="muted">Requested access:</p>
  <ul>${scopeList}</ul>

  <form method="POST" action="${escapeHtml(this.publicUrl)}/oauth/approve">
    <input type="hidden" name="pending_id" value="${escapeHtml(pending.id)}">
    <label for="email">Email</label>
    <input id="email" name="email" type="email" required placeholder="you@studio.com" autocomplete="email" autofocus>
    <button type="submit">Authorize</button>
  </form>
</body>
</html>`);
  }

  /**
   * Called by POST /oauth/approve once the user has identified themselves.
   * Returns the URL to redirect the browser to, with code and state attached.
   */
  completeAuthorization(pendingId: string, email: string): string {
    const pending = this.pending.get(pendingId);
    if (!pending) throw new InvalidRequestError('authorization request not found or expired');
    this.pending.delete(pendingId);

    const code = token();
    this.codes.set(code, {
      clientId: pending.clientId,
      userId: email.toLowerCase(),
      redirectUri: pending.redirectUri,
      scopes: pending.scopes,
      codeChallenge: pending.codeChallenge,
      resource: pending.resource,
      expires_at: Date.now() + CODE_TTL_MS
    });

    const target = new URL(pending.redirectUri);
    target.searchParams.set('code', code);
    if (pending.state !== undefined) target.searchParams.set('state', pending.state);
    return target.toString();
  }

  async challengeForAuthorizationCode(_client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const issued = this.codes.get(authorizationCode);
    if (!issued) throw new InvalidGrantError('invalid authorization code');
    return issued.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL
  ): Promise<OAuthTokens> {
    this.sweep();

    const issued = this.codes.get(authorizationCode);
    if (!issued) throw new InvalidGrantError('invalid authorization code');
    // Single use, whatever happens next.
    this.codes.delete(authorizationCode);

    if (issued.expires_at < Date.now()) throw new InvalidGrantError('authorization code expired');
    if (issued.clientId !== client.client_id) throw new InvalidGrantError('authorization code was issued to a different client');
    if (redirectUri !== undefined && redirectUri !== issued.redirectUri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request');
    }

    // PKCE itself is verified by the SDK's token handler against
    // challengeForAuthorizationCode above; this only pins the audience.
    const audience = resource?.toString() ?? issued.resource;
    return this.issue(client.client_id, issued.userId, issued.scopes, audience);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL
  ): Promise<OAuthTokens> {
    const existing = this.refreshTokens.get(refreshToken);
    // Rotation means a replayed refresh token lands here: invalid_grant is
    // what a client needs to see so it starts a fresh authorization.
    if (!existing) throw new InvalidGrantError('invalid or already-used refresh token');
    if (existing.clientId !== client.client_id) throw new InvalidGrantError('refresh token was issued to a different client');

    // Rotate: the old refresh token stops working as soon as it is used.
    this.refreshTokens.delete(refreshToken);

    const granted = scopes && scopes.length > 0 ? scopes.filter(s => existing.scopes.includes(s)) : existing.scopes;
    return this.issue(client.client_id, existing.userId, granted, resource?.toString() ?? existing.resource);
  }

  async verifyAccessToken(accessToken: string): Promise<AuthInfo> {
    const issued = this.accessTokens.get(accessToken);
    if (!issued) throw new InvalidTokenError('invalid access token');
    if (issued.expires_at < Date.now()) {
      this.accessTokens.delete(accessToken);
      throw new InvalidTokenError('access token expired');
    }

    return {
      token: accessToken,
      clientId: issued.clientId,
      scopes: issued.scopes,
      expiresAt: Math.floor(issued.expires_at / 1000),
      ...(issued.resource ? { resource: new URL(issued.resource) } : {}),
      // Carried into tool handlers, which read user_id to scope projects.
      extra: { user_id: issued.userId }
    };
  }

  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    this.accessTokens.delete(request.token);
    this.refreshTokens.delete(request.token);
  }

  private issue(clientId: string, userId: string, scopes: string[], resource: string | undefined): OAuthTokens {
    const accessToken = token();
    const refreshToken = token();
    const record: IssuedToken = {
      clientId,
      userId,
      scopes,
      resource,
      expires_at: Date.now() + ACCESS_TOKEN_TTL_S * 1000
    };

    this.accessTokens.set(accessToken, record);
    this.refreshTokens.set(refreshToken, { ...record, expires_at: Date.now() + 30 * 24 * 60 * 60 * 1000 });

    return {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_S,
      refresh_token: refreshToken,
      scope: scopes.join(' ')
    };
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, p] of this.pending) if (now - p.created_at > PENDING_TTL_MS) this.pending.delete(id);
    for (const [code, c] of this.codes) if (c.expires_at < now) this.codes.delete(code);
    for (const [t, a] of this.accessTokens) if (a.expires_at < now) this.accessTokens.delete(t);
  }
}

/**
 * Static-token verifier for AUTH_MODE=token, so curl and CI do not have to
 * walk an OAuth flow.
 */
export class StaticTokenVerifier {
  constructor(private readonly expected: string, private readonly userId = 'demo-user') {}

  async verifyAccessToken(accessToken: string): Promise<AuthInfo> {
    if (accessToken !== this.expected) throw new InvalidTokenError('invalid access token');
    return {
      token: accessToken,
      clientId: 'static-client',
      scopes: ['catalog:read', 'projects:read', 'projects:write'],
      // The bearer middleware requires an expiry, so the static token carries
      // a rolling one. It is a development convenience, not a credential.
      expiresAt: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_TTL_S,
      extra: { user_id: this.userId }
    };
  }
}

/** PKCE S256 helper, used by the end-to-end test client. */
export function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch =>
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  );
}
