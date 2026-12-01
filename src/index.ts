import express, { type Request, type RequestHandler, type Response } from 'express';
import cors from 'cors';

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';

import { config, issuerUrl, resourceUrl } from './config.js';
import { DemoOAuthProvider, StaticTokenVerifier } from './auth/provider.js';
import { createMcpServer } from './mcp/server.js';
import { catalogMeta } from './catalog/store.js';

const app = express();
app.set('trust proxy', config.trustProxyHops);

app.use(
  cors({
    origin: true,
    exposedHeaders: ['mcp-session-id', 'mcp-protocol-version', 'www-authenticate'],
    allowedHeaders: ['content-type', 'authorization', 'mcp-session-id', 'mcp-protocol-version', 'last-event-id']
  })
);

const provider = new DemoOAuthProvider(config.publicUrl);

// --- OAuth ----------------------------------------------------------------

if (config.authMode === 'oauth') {
  // Mounts /authorize, /token, /register and /revoke, plus the
  // .well-known metadata documents Claude and ChatGPT discover the server
  // through. Must be mounted at the application root.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: issuerUrl(),
      resourceServerUrl: resourceUrl(),
      resourceName: 'Scour catalog',
      scopesSupported: ['catalog:read', 'projects:read', 'projects:write'],
      serviceDocumentationUrl: new URL('https://github.com/spaceZ317/scour-mcp#readme')
    })
  );

  // Completes the login step rendered by DemoOAuthProvider.authorize.
  app.post('/oauth/approve', express.urlencoded({ extended: false }), (req: Request, res: Response) => {
    const pendingId = typeof req.body?.pending_id === 'string' ? req.body.pending_id : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';

    if (!pendingId || !email) {
      res.status(400).type('text/plain').send('Both pending_id and email are required.');
      return;
    }

    try {
      res.redirect(302, provider.completeAuthorization(pendingId, email));
    } catch (error) {
      res
        .status(400)
        .type('text/plain')
        .send(`${error instanceof Error ? error.message : 'authorization failed'}. Start again from the client.`);
    }
  });
}

// --- MCP ------------------------------------------------------------------

const authGuard: RequestHandler =
  config.authMode === 'oauth'
    ? requireBearerAuth({
        verifier: provider,
        requiredScopes: ['catalog:read'],
        resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl())
      })
    : config.authMode === 'token'
      ? requireBearerAuth({ verifier: new StaticTokenVerifier(config.demoBearerToken) })
      : (_req, _res, next) => next();

/**
 * One server and transport per request. Stateless, so there is nothing to
 * clean up between calls and nothing to pin a client to one instance.
 */
async function handleMcp(req: Request, res: Response): Promise<void> {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('[mcp] request failed', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null
      });
    }
  }
}

app.post('/mcp', authGuard, express.json({ limit: '4mb' }), (req, res) => void handleMcp(req, res));

// GET and DELETE are not used in stateless mode, but answering them properly
// beats letting a client hang on a 404.
app.get('/mcp', authGuard, (_req, res) => {
  res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'This server runs stateless Streamable HTTP; use POST /mcp.' },
    id: null
  });
});
app.delete('/mcp', authGuard, (_req, res) => res.status(405).set('Allow', 'POST').end());

// --- Operations -----------------------------------------------------------

app.get('/healthz', (_req, res) => {
  res.json({ status: 'ok', ...catalogMeta(), auth_mode: config.authMode, version: config.serverVersion });
});

app.get('/', (_req, res) => {
  const meta = catalogMeta();
  res
    .type('text/plain')
    .send(
      [
        `Scour MCP server v${config.serverVersion}`,
        `${meta.pieces} pieces from ${meta.galleries} galleries (mock catalog).`,
        '',
        `MCP endpoint:    POST ${config.publicUrl}/mcp`,
        `Auth mode:       ${config.authMode}`,
        config.authMode === 'oauth'
          ? `Discovery:       ${config.publicUrl}/.well-known/oauth-authorization-server`
          : 'Auth:            send Authorization: Bearer <DEMO_BEARER_TOKEN>',
        '',
        'Add it to Claude or ChatGPT as a custom connector using the MCP endpoint above.'
      ].join('\n')
    );
});

const server = app.listen(config.port, () => {
  const meta = catalogMeta();
  console.log(`scour-mcp listening on :${config.port}`);
  console.log(`  public url   ${config.publicUrl}`);
  console.log(`  mcp endpoint POST ${config.publicUrl}/mcp`);
  console.log(`  auth mode    ${config.authMode}`);
  console.log(`  catalog      ${meta.pieces} pieces, ${meta.galleries} galleries`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    console.log(`\n${signal} received, closing`);
    server.close(() => process.exit(0));
  });
}
