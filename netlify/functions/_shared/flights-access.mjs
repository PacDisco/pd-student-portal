// netlify/functions/_shared/flights-access.mjs
//
// Who may use the Flights dashboard's APIs (/api/flight-details,
// /api/flight-documents, /api/flights-update).
//
// /api/* is outside auth-gate.js, so the /flights/ page being gated does NOT
// protect these functions. Same rule as the page, imported from
// edge-functions/lib/dashboard-access.js so the page and API can't disagree:
// admin, or the person's dashboard grants, or (no grants record yet) the
// dashboard's allowedRoles. This is how the travel agent gets in: give their
// login the "flights" dashboard and nothing else.

import { getStore } from "@netlify/blobs";
import { verifiedUser, actorName } from "./identity.mjs";
import { canAccess, normalizeGrants } from "../../edge-functions/lib/dashboard-access.js";

export const DASHBOARD_SLUG = "flights";
// Keep in step with flights/dashboard.json → allowedRoles.
export const DEFAULT_ALLOWED_ROLES = ["admin", "operations", "flights"];

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  });
}

function store() {
  try {
    return getStore({ name: "dashboards", consistency: "strong" });
  } catch {
    const siteID = process.env.NETLIFY_SITE_ID || process.env.SITE_ID;
    const token = process.env.NETLIFY_BLOBS_TOKEN || process.env.NETLIFY_API_TOKEN;
    return siteID && token ? getStore({ name: "dashboards", consistency: "strong", siteID, token }) : null;
  }
}

async function accessInputs() {
  const s = store();
  let grants = null;
  let dashboard = { slug: DASHBOARD_SLUG, allowedRoles: DEFAULT_ALLOWED_ROLES };
  if (s) {
    try {
      const raw = await s.get("grants", { type: "json" });
      grants = raw ? normalizeGrants(raw) : null;
    } catch (e) {
      // A failed read must not widen access: null = legacy role rule, which is stricter.
      console.warn("[flights] grants read failed:", e.message);
    }
    try {
      const perms = await s.get("permissions", { type: "json" });
      const entry = (perms?.dashboards || []).find((d) => d.slug === DASHBOARD_SLUG);
      if (entry) dashboard = entry;
    } catch { /* defaults */ }
  }
  return { grants, dashboard };
}

/** @returns {Promise<Response | {email,name,roles,actor}>} a Response means "stop, send this". */
export async function requireFlightsUser(req, label = "flights", deps = {}) {
  const verify = deps.verifiedUser || verifiedUser;
  const user = await verify(req, label);
  if (!user) return json({ error: "Sign in required." }, 401);
  const { grants, dashboard } = deps.accessInputs ? await deps.accessInputs() : await accessInputs();
  const ok = canAccess({ email: user.email, roles: user.roles, slug: DASHBOARD_SLUG, dashboard, grants });
  if (!ok) return json({ error: "You don't have access to the Flights dashboard." }, 403);
  return { ...user, actor: actorName(user) };
}
