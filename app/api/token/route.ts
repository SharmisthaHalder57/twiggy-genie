import { issueToken } from '@/lib/auth';
import { json, withUser } from '@/lib/http';

// A logged-in user creates a bearer token for Claude Desktop, Cursor or MCP Inspector.
export const POST = (req: Request) => withUser(req, async (user) => json({ token: await issueToken(user.id, 'mcp') }));
