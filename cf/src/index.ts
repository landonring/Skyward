import { readCookie, randomId } from "./util";
import * as admin from "./admin";

export interface Env {
  ASSETS: Fetcher;
  AI: Ai;
  CACHE_KV: KVNamespace;
  DB: D1Database;
  LAYOUTS: R2Bucket;
  PREFER_FREE_SOURCES: string;
  ADMIN_PASSWORD?: string;
}

const VOTER_COOKIE = "skyward_voter";
const VOTE_GOAL = 500;
const GOOGLE_SITE_VERIFICATION =
  "google-site-verification: googled68825aea2078866.html";

async function voteStatus(env: Env, voterId: string | null): Promise<Response> {
  const { count } = ((await env.DB.prepare("SELECT COUNT(*) as count FROM votes").first()) ??
    { count: 0 }) as { count: number };
  let voted = false;
  if (voterId) {
    const row = await env.DB.prepare("SELECT 1 FROM votes WHERE voter_id = ?").bind(voterId).first();
    voted = !!row;
  }
  return Response.json({ count, goal: VOTE_GOAL, voted });
}

async function voteCast(request: Request, env: Env): Promise<Response> {
  let voterId = readCookie(request, VOTER_COOKIE);
  if (!voterId) voterId = randomId();

  await env.DB.prepare("INSERT OR IGNORE INTO votes (voter_id) VALUES (?)").bind(voterId).run();
  const { count } = ((await env.DB.prepare("SELECT COUNT(*) as count FROM votes").first()) ??
    { count: 0 }) as { count: number };

  const res = Response.json({ count, goal: VOTE_GOAL, voted: true });
  res.headers.append(
    "Set-Cookie",
    `${VOTER_COOKIE}=${encodeURIComponent(voterId)}; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 3650}; Path=/`
  );
  return res;
}

// The locally-running tracker app (a different origin) posts bug reports
// here directly, so this route needs real CORS handling — a preflight
// OPTIONS response plus the header on the actual POST response.
function withCors(res: Response): Response {
  res.headers.set("Access-Control-Allow-Origin", "*");
  return res;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Workers assets redirect .html requests to an extensionless URL. Google
    // checks this exact filename, so serve the verification body directly.
    if (url.pathname === "/googled68825aea2078866.html") {
      return new Response(GOOGLE_SITE_VERIFICATION, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=0, must-revalidate",
        },
      });
    }

    if (url.pathname === "/version.json") {
      // The locally-running tracker app fetches this cross-origin to check
      // for updates, so it needs a permissive CORS header — scoped to just
      // this one static file, not opened up site-wide.
      const assetRes = await env.ASSETS.fetch(request);
      const res = new Response(assetRes.body, assetRes);
      res.headers.set("Access-Control-Allow-Origin", "*");
      res.headers.set("Cache-Control", "public, max-age=300");
      return res;
    }

    // Directory indexes otherwise 307 from /blog to /blog/. Keep the canonical
    // extensionless URL stable by serving the generated blog index directly.
    if (url.pathname === "/blog") {
      const target = new URL(request.url);
      target.pathname = "/blog/";
      return env.ASSETS.fetch(new Request(target.toString(), request));
    }

    if (url.pathname === "/api/issues") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "content-type",
          },
        });
      }
      if (request.method === "POST") return withCors(await admin.issuesSubmit(request, env));
    }

    if (url.pathname === "/api/admin/enabled") return admin.adminEnabled(env);
    if (url.pathname === "/api/admin/login" && request.method === "POST") return admin.adminLogin(request, env);
    if (url.pathname === "/api/admin/logout" && request.method === "POST") return admin.adminLogout(request, env);
    if (url.pathname === "/api/admin/stats") return admin.adminStats(request, env);
    if (url.pathname === "/api/admin/issues") return admin.adminListIssues(request, env);
    const issueMatch = url.pathname.match(/^\/api\/admin\/issues\/([^/]+)$/);
    if (issueMatch && request.method === "POST") return admin.adminSetIssueStatus(request, env, issueMatch[1]);

    if (url.pathname === "/api/votes") {
      if (request.method === "GET") return voteStatus(env, readCookie(request, VOTER_COOKIE));
      if (request.method === "POST") return voteCast(request, env);
    }

    if (url.pathname.startsWith("/api/")) {
      // Not implemented here — the frontend already degrades gracefully
      // when these fail.
      return new Response(JSON.stringify({ error: "not implemented" }), {
        status: 501,
        headers: { "content-type": "application/json" },
      });
    }

    return env.ASSETS.fetch(request);
  },
};
