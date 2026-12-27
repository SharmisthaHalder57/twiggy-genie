import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { bearer, userByToken } from '@/lib/auth';
import { buildMcpServer } from '@/lib/mcp';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Stateless Streamable HTTP: a fresh server per request, so it works on serverless.
export async function POST(req: Request) {
  const user = await userByToken(bearer(req));
  if (!user) return Response.json({ error: 'Invalid or missing bearer token' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const server = buildMcpServer(user);
  await server.connect(transport);
  return transport.handleRequest(req);
}

const notAllowed = () => new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
export const GET = notAllowed;
export const DELETE = notAllowed;
