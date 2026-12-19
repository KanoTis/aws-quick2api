import { callOAuthQbsEvent } from "./oauth-qbs.js";
import { parseQuickCredential } from "./outpost-singleton.js";
import { callWebQbsProxy } from "./web-client.js";

/**
 * Account-level customize state (skills + connectors) as seen by the logged-in user.
 *
 * Skills      -> `api/capabilities` (`skills[].enabled`), disabled via ws-rpc `skill_toggle`.
 * Connectors  -> `permissions/batch-get` / `permissions/batch-update` on the qbsproxy account root
 *               (`.../accounts/<id>/permissions/...`, NOT under `/invocations/`). The per-connector
 *               switch the Connections tab renders writes `preferenceValue: "ALWAYS_DENY"` plus a
 *               `forbid` cedar policy; that is the only channel that actually turns tools off.
 * Connector ids come from `api/capabilities.allToolNames` -> `api/resolve-pps-ids`
 * (`{success, results:{<tool>:{connector_id, action_id, pairs}}}`).
 */
export interface AccountExtensionsDisabled {
  skills: number;
  connectors: number;
  /** Connectors that stayed enabled after every known write path. */
  stillEnabled: string[];
}

type ParsedCred = ReturnType<typeof parseQuickCredential>;

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** qbs-event / qbsproxy wrap the payload as `{type,id,status,headers,body}` (often double-encoded). */
function unwrap(raw: unknown): Record<string, unknown> | null {
  let cur: unknown = raw;
  for (let i = 0; i < 3; i += 1) {
    if (typeof cur === "string") {
      try {
        cur = JSON.parse(cur);
        continue;
      } catch {
        return null;
      }
    }
    const rec = asRecord(cur);
    if (!rec) return null;
    if (rec.body !== undefined) {
      cur = rec.body;
      continue;
    }
    return rec;
  }
  return asRecord(cur);
}

function pickPayload(raw: unknown, frameType: string): Record<string, unknown> | null {
  const obj = unwrap(raw);
  if (!obj) return null;
  const frames = Array.isArray(obj.frames) ? obj.frames : null;
  if (frames) {
    for (const f of frames) {
      const frame = asRecord(f);
      if (!frame || frame.type !== frameType) continue;
      const payload = asRecord(frame.payload);
      if (payload) return payload;
    }
  }
  return obj;
}

async function callRaw(
  cred: ParsedCred,
  path: string,
  method: "GET" | "POST",
  body: Record<string, unknown>,
  proxyUrl: string | undefined,
  raw: boolean,
): Promise<unknown> {
  if (cred.mode === "oauth" && cred.oauth) {
    return callOAuthQbsEvent(cred.oauth, path, method, body, proxyUrl);
  }
  if (cred.mode === "web" && cred.web) {
    return callWebQbsProxy(cred.web, path, method, body, proxyUrl, undefined, undefined, { noInvocations: raw });
  }
  throw new Error("account extensions require an oauth: or web: credential");
}

const pps = (cred: ParsedCred, path: string, body: Record<string, unknown>, proxyUrl?: string) =>
  callRaw(cred, path, "POST", body, proxyUrl, true);

async function readSkills(cred: ParsedCred, proxyUrl?: string): Promise<Array<{ id: string; enabled: boolean }>> {
  const raw = await callRaw(cred, "api/capabilities?force_refresh=true", "GET", {}, proxyUrl, false);
  const payload = pickPayload(raw, "capabilities_list");
  const list = Array.isArray(payload?.skills) ? payload.skills : [];
  const out: Array<{ id: string; enabled: boolean }> = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = typeof rec.id === "string" ? rec.id : typeof rec.skill_id === "string" ? rec.skill_id : "";
    if (!id) continue;
    out.push({ id, enabled: rec.enabled === true });
  }
  return out;
}

/** Tool names the current session would expose — the input to `resolve-pps-ids`. */
async function readToolNames(cred: ParsedCred, proxyUrl?: string): Promise<string[]> {
  const raw = await callRaw(cred, "api/capabilities", "GET", {}, proxyUrl, false);
  const payload = pickPayload(raw, "capabilities_list");
  const tools = Array.isArray(payload?.allToolNames) ? payload.allToolNames : [];
  return tools.filter((t): t is string => typeof t === "string" && t.length > 0);
}

/** Maps tool names to their connector ids. */
async function resolveConnectorIds(
  cred: ParsedCred,
  toolNames: string[],
  proxyUrl?: string,
): Promise<Map<string, Set<string>>> {
  const byConnector = new Map<string, Set<string>>();
  const chunkSize = 64;
  for (let i = 0; i < toolNames.length; i += chunkSize) {
    const chunk = toolNames.slice(i, i + chunkSize);
    let payload: Record<string, unknown> | null = null;
    try {
      payload = unwrap(await callRaw(cred, "api/resolve-pps-ids", "POST", { tool_names: chunk }, proxyUrl, false));
    } catch {
      continue;
    }
    if (!payload) continue;
    const results = asRecord(payload.results);
    const entries = results ? Object.values(results) : Object.values(payload);
    for (const value of entries) {
      const entry = asRecord(value);
      if (!entry) continue;
      const pairs = Array.isArray(entry.pairs) ? entry.pairs : [];
      for (const p of pairs.length ? pairs : [entry]) {
        const pair = asRecord(p);
        const cid = typeof pair?.connector_id === "string" ? pair.connector_id : "";
        const aid = typeof pair?.action_id === "string" ? pair.action_id : "";
        if (!cid) continue;
        const set = byConnector.get(cid) ?? new Set<string>();
        if (aid) set.add(aid);
        byConnector.set(cid, set);
      }
    }
  }
  return byConnector;
}

const userIdCache = new Map<string, string>();

/**
 * `permissions/batch-get` rejects a request without `identityContext.userId` (400). The ARN is not in
 * `api/capabilities`; `api/chat-agents` carries it.
 */
export async function resolveIdentityUserId(cred: ParsedCred, proxyUrl?: string): Promise<string> {
  const key = cred.oauth?.accountId || cred.web?.accountId || cred.oauth?.clientId || "unknown";
  const cached = userIdCache.get(key);
  if (cached) return cached;
  try {
    const raw = await callRaw(cred, "api/chat-agents", "GET", {}, proxyUrl, false);
    const text = JSON.stringify(raw);
    const m = /arn:aws:quicksight:[^"\\]+user-internal[^"\\]*/.exec(text);
    if (m) {
      userIdCache.set(key, m[0]);
      return m[0];
    }
  } catch {
    // fall through
  }
  return "";
}

interface ConnectorPolicyState {
  preferenceValue: string;
  enabled: boolean | null;
  targetUserId: string;
}

async function readConnectorPolicies(
  cred: ParsedCred,
  connectorIds: string[],
  proxyUrl?: string,
  userId?: string,
): Promise<Map<string, ConnectorPolicyState>> {
  const out = new Map<string, ConnectorPolicyState>();
  if (!connectorIds.length) return out;
  // The endpoint rejects oversized query batches (16 fails silently), so stay small.
  const chunkSize = 5;
  for (let i = 0; i < connectorIds.length; i += chunkSize) {
    const chunk = connectorIds.slice(i, i + chunkSize);
    const queries: Record<string, unknown[]> = {};
    for (const id of chunk) queries[id] = [];
    const body: Record<string, unknown> = { connectorQueries: queries, scope: "USER", surface: "WEB" };
    if (userId) body.identityContext = { userId };
    let payload: Record<string, unknown> | null = null;
    try {
      payload = unwrap(await pps(cred, "permissions/batch-get", body, proxyUrl));
    } catch {
      continue;
    }
    const policies = asRecord(payload?.connectorPolicies);
    if (!policies) continue;
    for (const [cid, value] of Object.entries(policies)) {
      const first = Array.isArray(value) ? asRecord(value[0]) : null;
      if (!first) continue;
      out.set(cid, {
        preferenceValue: typeof first.preferenceValue === "string" ? first.preferenceValue : "",
        enabled: typeof first.enabled === "boolean" ? first.enabled : null,
        targetUserId: typeof first.targetUserId === "string" ? first.targetUserId : "",
      });
    }
  }
  return out;
}

/** Payload the Connections tab sends when a switch goes off (verified live against quick.aws.com). */
export function buildConnectorDenyPayload(
  connectorIds: string[],
  scopeId: string,
  actionsByConnector?: Map<string, Set<string>>,
): Record<string, unknown> {
  const connectorPolicies: Record<string, unknown[]> = {};
  for (const id of connectorIds) {
    const actions = [...(actionsByConnector?.get(id) ?? [])];
    const actionIds = actions.length ? actions : ["_ALL"];
    connectorPolicies[id] = actionIds.map((actionId) => ({
      actionId,
      preferenceValue: "ALWAYS_DENY",
      enabled: false,
      surface: "WEB",
      scopeId,
      cedarPolicies: [{ cedar: "forbid(principal, action, resource);", behavior: "DENY" }],
    }));
  }
  return { scope: "USER", connectorPolicies };
}

/** Disables every skill and every connector. Connectors that refuse stay in `stillEnabled`. */
export async function disableAccountExtensions(
  cred: ParsedCred,
  proxyUrl?: string,
): Promise<AccountExtensionsDisabled> {
  const skills = await readSkills(cred, proxyUrl);
  let disabledSkills = 0;
  for (const skill of skills) {
    if (!skill.enabled) continue;
    try {
      await callRaw(
        cred,
        "api/ws-rpc",
        "POST",
        { type: "skill_toggle", payload: { skill_id: skill.id, enabled: false } },
        proxyUrl,
        false,
      );
      disabledSkills += 1;
    } catch {
      // best-effort: a single skill must not abort the sweep
    }
  }

  let disabledConnectors = 0;
  const stillEnabled: string[] = [];
  try {
    const toolNames = await readToolNames(cred, proxyUrl);
    const byConnector = await resolveConnectorIds(cred, toolNames, proxyUrl);
    const ids = [...byConnector.keys()];
    const userId = await resolveIdentityUserId(cred, proxyUrl);
    const before = await readConnectorPolicies(cred, ids, proxyUrl, userId || undefined);
    const scopeId = userId || [...before.values()].map((p) => p.targetUserId).find((v) => v.length > 0) || "";
    const toDeny = ids.filter((id) => before.get(id)?.preferenceValue !== "ALWAYS_DENY");
    if (toDeny.length && scopeId) {
      // One connector per call: a batch is rejected wholesale when any member is unknown.
      for (const id of toDeny) {
        try {
          await pps(
            cred,
            "permissions/batch-update",
            buildConnectorDenyPayload([id], scopeId, byConnector),
            proxyUrl,
          );
        } catch {
          // a rejected connector must not skip the read-back
        }
      }
    }
    // The policy store is eventually consistent: give the writes a moment before verifying.
    if (toDeny.length) await new Promise((r) => setTimeout(r, 800));
    const after = await readConnectorPolicies(cred, ids, proxyUrl, scopeId || undefined);
    for (const id of ids) {
      if (after.get(id)?.preferenceValue === "ALWAYS_DENY") disabledConnectors += 1;
      else stillEnabled.push(id);
    }
  } catch {
    // connector sweep is best-effort
  }
  return { skills: disabledSkills, connectors: disabledConnectors, stillEnabled };
}
