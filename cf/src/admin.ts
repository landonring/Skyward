import { readCookie, randomId, safeEqual } from "./util";

export interface AdminEnv {
  DB: D1Database;
  CACHE_KV: KVNamespace;
  ADMIN_PASSWORD?: string;
}

const COOKIE_NAME = "skyward_admin";
const SESSION_TTL = 60 * 60 * 12; // 12 hours, matches the old Python session TTL

async function requireAdmin(request: Request, env: AdminEnv): Promise<boolean> {
  const token = readCookie(request, COOKIE_NAME);
  if (!token) return false;
  const v = await env.CACHE_KV.get(`admin_session:${token}`);
  return v !== null;
}

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "admin login required" }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });
}

// ---- public: bug report submit -----------------------------------------
export async function issuesSubmit(request: Request, env: AdminEnv): Promise<Response> {
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const title = String(payload?.title || "").trim().slice(0, 120);
  const description = String(payload?.description || "").trim().slice(0, 2000);
  const page = String(payload?.page || "").trim().slice(0, 200);
  if (!title || !description) {
    return Response.json({ error: "title and description are required" }, { status: 400 });
  }
  const id = randomId().slice(0, 16);
  const createdAt = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "INSERT INTO issues (id, created_at, title, description, page, status) VALUES (?, ?, ?, ?, ?, 'open')"
  )
    .bind(id, createdAt, title, description, page)
    .run();
  return Response.json({ id, created_at: createdAt, title, description, page, status: "open" });
}

// ---- admin: auth ---------------------------------------------------------
export async function adminEnabled(env: AdminEnv): Promise<Response> {
  return Response.json({ enabled: !!env.ADMIN_PASSWORD });
}

export async function adminLogin(request: Request, env: AdminEnv): Promise<Response> {
  if (!env.ADMIN_PASSWORD) {
    return Response.json({ error: "Admin login is not configured (set ADMIN_PASSWORD)." }, { status: 503 });
  }
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    payload = {};
  }
  const password = String(payload?.password || "").trim();
  if (!safeEqual(password, env.ADMIN_PASSWORD)) {
    return Response.json({ error: "Wrong password" }, { status: 401 });
  }
  const token = randomId() + randomId();
  await env.CACHE_KV.put(`admin_session:${token}`, "1", { expirationTtl: SESSION_TTL });
  const res = Response.json({ ok: true });
  res.headers.set(
    "Set-Cookie",
    `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}; Path=/`
  );
  return res;
}

export async function adminLogout(request: Request, env: AdminEnv): Promise<Response> {
  const token = readCookie(request, COOKIE_NAME);
  if (token) await env.CACHE_KV.delete(`admin_session:${token}`);
  const res = Response.json({ ok: true });
  res.headers.set("Set-Cookie", `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Max-Age=0; Path=/`);
  return res;
}

// ---- admin: stats (adapted for a stateless Worker — no per-process
// uptime/live-listener concept, so this reports site-content health instead) --
export async function adminStats(request: Request, env: AdminEnv): Promise<Response> {
  if (!(await requireAdmin(request, env))) return unauthorized();
  const { count: voteCount } = ((await env.DB.prepare("SELECT COUNT(*) as count FROM votes").first()) ?? {
    count: 0,
  }) as { count: number };
  const { count: openIssues } = ((await env.DB.prepare(
    "SELECT COUNT(*) as count FROM issues WHERE status = 'open'"
  ).first()) ?? { count: 0 }) as { count: number };
  const { count: totalIssues } = ((await env.DB.prepare("SELECT COUNT(*) as count FROM issues").first()) ?? {
    count: 0,
  }) as { count: number };
  return Response.json({
    votes: voteCount,
    open_issues: openIssues,
    total_issues: totalIssues,
  });
}

// ---- admin: bug reports ---------------------------------------------------
export async function adminListIssues(request: Request, env: AdminEnv): Promise<Response> {
  if (!(await requireAdmin(request, env))) return unauthorized();
  const { results } = await env.DB.prepare("SELECT * FROM issues ORDER BY created_at DESC").all();
  return Response.json({ reports: results });
}

export async function adminSetIssueStatus(request: Request, env: AdminEnv, id: string): Promise<Response> {
  if (!(await requireAdmin(request, env))) return unauthorized();
  let payload: any;
  try {
    payload = await request.json();
  } catch {
    payload = {};
  }
  const status = payload?.status;
  if (status !== "open" && status !== "resolved") {
    return Response.json({ error: "invalid status" }, { status: 400 });
  }
  const row = await env.DB.prepare("SELECT id FROM issues WHERE id = ?").bind(id).first();
  if (!row) return Response.json({ error: "Unknown report" }, { status: 404 });
  await env.DB.prepare("UPDATE issues SET status = ? WHERE id = ?").bind(status, id).run();
  return Response.json({ id, status });
}

