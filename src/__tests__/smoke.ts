/**
 * End-to-end check against a running server, over real HTTP, with a real MCP
 * client — not an in-process shortcut. Two phases:
 *
 *   1. AUTH_MODE=token: connect, list tools, and walk the designer's workflow
 *      from the brief to a costed project.
 *   2. AUTH_MODE=oauth: register a client dynamically, complete the
 *      authorization-code flow with PKCE, exchange the code for a token, and
 *      call a tool with it.
 *
 * Run with `npm run smoke`. Prints a transcript, exits non-zero on failure.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { s256 } from '../auth/provider.js';

const TOKEN_PORT = 3987;
const OAUTH_PORT = 3988;
const BEARER = 'smoke-test-token';

function heading(text: string): void {
  console.log(`\n${'─'.repeat(72)}\n${text}\n${'─'.repeat(72)}`);
}

/** Loose shape for the OAuth documents this script pokes at. */
type Json = Record<string, unknown> & { [key: string]: any };

async function readJson(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content
    .filter(c => c.type === 'text')
    .map(c => c.text ?? '')
    .join('\n');
}

async function startServer(port: number, env: Record<string, string>): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['dist/index.js'], {
    env: { ...process.env, PORT: String(port), PUBLIC_URL: `http://127.0.0.1:${port}`, ...env },
    stdio: ['ignore', 'pipe', 'inherit']
  });

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`server on :${port} did not start in time`)), 15000);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.on('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`server exited early with code ${code}`));
    });
  });

  return child;
}

async function connect(port: number, accessToken: string): Promise<Client> {
  const client = new Client({ name: 'scour-smoke-test', version: '0.1.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } }
    })
  );
  return client;
}

async function workflowPhase(): Promise<void> {
  const server = await startServer(TOKEN_PORT, { AUTH_MODE: 'token', DEMO_BEARER_TOKEN: BEARER });

  try {
    const client = await connect(TOKEN_PORT, BEARER);

    heading('Tools the assistant sees');
    const { tools } = await client.listTools();
    for (const tool of tools) {
      console.log(`  ${tool.name} — ${(tool.description ?? '').split('\n')[0]}`);
    }
    assert.ok(tools.length >= 8, `expected at least 8 tools, got ${tools.length}`);
    assert.ok(tools.some(t => t.name === 'search_pieces'));

    heading('"Find me a walnut sideboard under 180 cm wide for under $4,000."');
    const searchResult = await client.callTool({
      name: 'search_pieces',
      arguments: { category: ['sideboard'], materials: ['walnut'], max_width_cm: 180, price_max: 4000 }
    });
    const searchText = textOf(searchResult);
    console.log(searchText);
    assert.match(searchText, /Fenwick Sideboard/);
    assert.match(searchText, /If none of these work/, 'relaxations should be offered');

    const structured = (searchResult as { structuredContent?: { results: Array<{ id: string }>; total_matches: number } })
      .structuredContent;
    assert.ok(structured, 'structured content should be returned');
    console.log(`\n(structured: ${structured.total_matches} matches, ${structured.results.length} returned)`);

    heading('Reading one piece properly');
    const piece = await client.callTool({ name: 'get_piece', arguments: { piece_id: 'fenwick-sideboard', verbosity: 'full' } });
    console.log(textOf(piece));

    heading('Comparing the two finalists');
    const comparison = await client.callTool({
      name: 'compare_pieces',
      arguments: { piece_ids: ['fenwick-sideboard', 'drava-sideboard'] }
    });
    console.log(textOf(comparison));

    heading('Saving to the designer\'s project');
    const projects = await client.callTool({ name: 'list_projects', arguments: {} });
    console.log(textOf(projects));

    const added = await client.callTool({
      name: 'add_pieces_to_project',
      arguments: {
        project_id: 'Calloway Residence',
        pieces: [
          { piece_id: 'fenwick-sideboard', room: 'dining room', note: 'client first choice' },
          { piece_id: 'drava-sideboard', room: 'dining room', note: 'backup, wider interior' }
        ]
      }
    });
    console.log(textOf(added));

    heading('Swapping a piece out');
    const swapped = await client.callTool({
      name: 'add_pieces_to_project',
      arguments: {
        project_id: 'Calloway Residence',
        pieces: [{ piece_id: 'kestrel-low-sideboard', room: 'dining room' }],
        replace_piece_id: 'drava-sideboard'
      }
    });
    console.log(textOf(swapped));

    heading('Costing the project');
    const cost = await client.callTool({ name: 'project_cost_summary', arguments: { project_id: 'Calloway Residence', group_by: 'room' } });
    const costText = textOf(cost);
    console.log(costText);
    assert.match(costText, /dining room/);

    heading('Errors a model can recover from');
    const bad = await client.callTool({ name: 'get_piece', arguments: { piece_id: 'no-such-piece' } });
    console.log(textOf(bad));
    assert.equal((bad as { isError?: boolean }).isError, true);

    const badProject = await client.callTool({
      name: 'add_pieces_to_project',
      arguments: { project_id: 'Nonexistent Project', pieces: [{ piece_id: 'fenwick-sideboard' }] }
    });
    console.log(textOf(badProject));
    assert.match(textOf(badProject), /Projects in this account/);

    await client.close();
  } finally {
    server.kill('SIGTERM');
  }
}

async function oauthPhase(): Promise<void> {
  const base = `http://127.0.0.1:${OAUTH_PORT}`;
  const server = await startServer(OAUTH_PORT, { AUTH_MODE: 'oauth' });

  try {
    heading('OAuth 2.1: discovery');
    const asMetadata = await readJson(await fetch(`${base}/.well-known/oauth-authorization-server`));
    console.log(`  issuer                 ${asMetadata.issuer}`);
    console.log(`  authorization_endpoint ${asMetadata.authorization_endpoint}`);
    console.log(`  token_endpoint         ${asMetadata.token_endpoint}`);
    console.log(`  registration_endpoint  ${asMetadata.registration_endpoint}`);
    console.log(`  pkce methods           ${(asMetadata.code_challenge_methods_supported ?? []).join(', ')}`);
    assert.ok((asMetadata.code_challenge_methods_supported ?? []).includes('S256'), 'S256 PKCE must be advertised');

    const prMetadata = await readJson(await fetch(`${base}/.well-known/oauth-protected-resource/mcp`));
    console.log(`  resource               ${prMetadata.resource}`);

    heading('OAuth 2.1: dynamic client registration');
    const redirectUri = 'http://localhost:45671/callback';
    const registration = await readJson(
      await fetch(`${base}/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Smoke Test Client',
          redirect_uris: [redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none'
        })
      })
    );
    console.log(`  client_id ${registration.client_id}`);
    assert.ok(registration.client_id, 'registration should return a client_id');

    heading('OAuth 2.1: authorization code with PKCE');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = s256(verifier);
    const state = randomBytes(8).toString('hex');

    const authorizeUrl = new URL(`${base}/authorize`);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('client_id', registration.client_id);
    authorizeUrl.searchParams.set('redirect_uri', redirectUri);
    authorizeUrl.searchParams.set('code_challenge', challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 'S256');
    authorizeUrl.searchParams.set('state', state);
    authorizeUrl.searchParams.set('scope', 'catalog:read projects:write');
    authorizeUrl.searchParams.set('resource', `${base}/mcp`);

    const loginPage = await (await fetch(authorizeUrl)).text();
    const pendingId = /name="pending_id" value="([^"]+)"/.exec(loginPage)?.[1];
    assert.ok(pendingId, 'the login page should carry a pending authorization id');
    console.log('  login page served, pending authorization created');

    const approval = await fetch(`${base}/oauth/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ pending_id: pendingId, email: 'designer@studio.com' }),
      redirect: 'manual'
    });
    const location = approval.headers.get('location');
    assert.ok(location, 'approval should redirect back to the client');
    const callback = new URL(location);
    const code = callback.searchParams.get('code');
    assert.ok(code, 'the redirect should carry an authorization code');
    assert.equal(callback.searchParams.get('state'), state, 'state must round-trip');
    console.log('  redirected back with code and state intact');

    const tokenResponse = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: verifier,
        client_id: registration.client_id,
        redirect_uri: redirectUri,
        resource: `${base}/mcp`
      })
    });
    const tokens = await readJson(tokenResponse);
    assert.equal(tokenResponse.status, 200, `token exchange failed: ${JSON.stringify(tokens)}`);
    assert.ok(tokens.access_token, 'an access token should be issued');
    assert.ok(tokens.refresh_token, 'a refresh token should be issued');
    console.log(`  access token issued, expires in ${tokens.expires_in}s, scope "${tokens.scope}"`);

    heading('OAuth 2.1: the wrong PKCE verifier is refused');
    const replayPage = await (await fetch(authorizeUrl)).text();
    const replayPending = /name="pending_id" value="([^"]+)"/.exec(replayPage)?.[1] ?? '';
    const replayApproval = await fetch(`${base}/oauth/approve`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ pending_id: replayPending, email: 'designer@studio.com' }),
      redirect: 'manual'
    });
    const replayCode = new URL(replayApproval.headers.get('location')!).searchParams.get('code')!;
    const badExchange = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: replayCode,
        code_verifier: randomBytes(32).toString('base64url'),
        client_id: registration.client_id,
        redirect_uri: redirectUri
      })
    });
    console.log(`  rejected with ${badExchange.status} ${(await readJson(badExchange)).error ?? ''}`);
    assert.ok(badExchange.status >= 400, 'a mismatched verifier must not get a token');

    heading('Unauthenticated calls are refused');
    const noAuth = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    });
    console.log(`  ${noAuth.status} ${noAuth.statusText}`);
    console.log(`  www-authenticate: ${noAuth.headers.get('www-authenticate')}`);
    assert.equal(noAuth.status, 401);
    assert.match(noAuth.headers.get('www-authenticate') ?? '', /resource_metadata/);

    heading('Calling a tool with the OAuth token, as the signed-in designer');
    const client = await connect(OAUTH_PORT, tokens.access_token);
    const created = await client.callTool({
      name: 'create_project',
      arguments: { name: 'Marlowe Loft', client: 'Marlowe', notes: 'Walnut and travertine, no chrome.' }
    });
    console.log(textOf(created));

    const listed = await client.callTool({ name: 'list_projects', arguments: {} });
    const listedText = textOf(listed);
    console.log(listedText);
    assert.match(listedText, /Marlowe Loft/, 'the project should be saved under the signed-in account');

    heading('Refresh token rotation');
    const refreshed = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: registration.client_id
      })
    });
    const rotated = await readJson(refreshed);
    assert.equal(refreshed.status, 200, `refresh failed: ${JSON.stringify(rotated)}`);
    assert.notEqual(rotated.refresh_token, tokens.refresh_token, 'the refresh token should rotate');
    console.log('  new access token issued, refresh token rotated');

    const reused = await fetch(`${base}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: registration.client_id
      })
    });
    console.log(`  the old refresh token is refused with ${reused.status}`);
    assert.ok(reused.status >= 400, 'a rotated refresh token must not work twice');

    await client.close();
  } finally {
    server.kill('SIGTERM');
  }
}

async function main(): Promise<void> {
  await workflowPhase();
  await oauthPhase();
  heading('All smoke checks passed');
}

main().catch(error => {
  console.error('\nSmoke test failed:', error);
  process.exit(1);
});
