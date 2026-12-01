import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { config } from '../config.js';
import { registerPrompts, registerTools } from './tools.js';

/**
 * A fresh McpServer per request.
 *
 * The transport runs stateless (no session id), which keeps the server
 * horizontally scalable and deployable to anything that can run a container or
 * a worker — no sticky sessions, no shared in-process state between requests.
 * Everything that must outlive a request (projects, tokens) lives in its own
 * store behind an interface, so moving those to Postgres or Redis does not
 * touch this file.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: config.serverName, version: config.serverVersion },
    {
      capabilities: { tools: {}, prompts: {} },
      instructions: [
        'Scour is a search engine for furniture and design pieces from independent galleries, studios and makers.',
        '',
        'The usual shape of a task: turn a brief into structured filters and call search_pieces; read one or two promising pieces in full with get_piece; line up finalists with compare_pieces; save them to the user\'s project and price the room.',
        '',
        'Dimensions are centimetres and prices are USD unless a listing says otherwise. Two things in this catalog are normal rather than errors, and worth saying out loud to the user rather than hiding: some galleries do not publish every dimension, and some do not publish a price. Results flag both.'
      ].join('\n')
    }
  );

  registerTools(server);
  registerPrompts(server);
  return server;
}
