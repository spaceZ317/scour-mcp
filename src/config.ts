export type AuthMode = 'oauth' | 'token' | 'none';
export type ResponseMode = 'both' | 'structured' | 'text';

function env(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

const rawAuthMode = env('AUTH_MODE', 'oauth');
if (!['oauth', 'token', 'none'].includes(rawAuthMode)) {
  throw new Error(`AUTH_MODE must be oauth, token or none (got "${rawAuthMode}")`);
}

const rawResponseMode = env('MCP_RESPONSE_MODE', 'both');
if (!['both', 'structured', 'text'].includes(rawResponseMode)) {
  throw new Error(`MCP_RESPONSE_MODE must be both, structured or text (got "${rawResponseMode}")`);
}

export const config = {
  port: Number.parseInt(env('PORT', '3000'), 10),
  publicUrl: env('PUBLIC_URL', `http://localhost:${env('PORT', '3000')}`).replace(/\/$/, ''),
  authMode: rawAuthMode as AuthMode,
  demoBearerToken: env('DEMO_BEARER_TOKEN', 'dev-token-change-me'),
  responseMode: rawResponseMode as ResponseMode,
  maxPageSize: Number.parseInt(env('MAX_PAGE_SIZE', '12'), 10),
  // Number of proxy hops in front of this server. Railway, Render and Fly all
  // put exactly one there. Kept narrow on purpose: `true` would let a caller
  // spoof X-Forwarded-For and walk around the OAuth endpoints' rate limits.
  trustProxyHops: Number.parseInt(env('TRUST_PROXY_HOPS', '1'), 10),
  serverName: 'scour',
  serverVersion: '0.1.0'
} as const;

export function issuerUrl(): URL {
  return new URL(config.publicUrl);
}

export function resourceUrl(): URL {
  return new URL(`${config.publicUrl}/mcp`);
}
