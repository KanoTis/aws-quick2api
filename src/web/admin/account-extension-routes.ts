import type http from "node:http";
import { disableAccountExtensions } from "../../aws-quick/account-extensions.js";
import { parseQuickCredential } from "../../aws-quick/outpost-singleton.js";
import { GatewayError } from "../../core/types.js";
import { isRecord } from "../../protocols/common.js";
import type { WebAdminContext } from "./route-helpers.js";

/**
 * POST /v1/admin/account-extensions/disable
 * Body: `{ slotIds?: string[] }` — omitted/empty targets every oauth/web credential.
 * Disables all skills and all PPS connectors per account; returns per-slot counts.
 */
export async function tryHandleAdminAccountExtensionRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: string,
  ctx: WebAdminContext,
): Promise<boolean> {
  const { config, keyPool, readJsonBody, sendJson } = ctx;

  if (route === "/v1/admin/account-extensions/disable" && req.method === "POST") {
    const rawBody = await readJsonBody(req, config.maxBodyBytes);
    if (!isRecord(rawBody)) {
      throw new GatewayError("JSON object expected.", 400, "invalid_request_error");
    }
    const body = rawBody as { slotIds?: unknown };
    const requestedIds = Array.isArray(body.slotIds)
      ? body.slotIds.map((id) => keyPool.resolveSlotId(String(id || "").trim())).filter(Boolean)
      : [];
    const requestedSet = new Set(requestedIds);
    const targets = keyPool
      .allManagedKeys()
      .filter((k) => requestedSet.size === 0 || requestedSet.has(k.slotId));

    const accounts: Array<{
      slotId: string;
      label?: string;
      skills?: number;
      connectors?: number;
      stillEnabled?: string[];
      error?: string;
    }> = new Array(targets.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (cursor < targets.length) {
        const idx = cursor++;
        const target = targets[idx];
        let cred;
        try {
          cred = parseQuickCredential(target.rawKey);
        } catch (err) {
          accounts[idx] = {
            slotId: target.slotId,
            label: target.label,
            error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
          };
          continue;
        }
        if (cred.mode !== "oauth" && cred.mode !== "web") continue;
        try {
          const done = await disableAccountExtensions(cred, target.proxyUrl);
          accounts[idx] = {
            slotId: target.slotId,
            label: target.label,
            skills: done.skills,
            connectors: done.connectors,
            stillEnabled: done.stillEnabled,
          };
        } catch (err) {
          accounts[idx] = {
            slotId: target.slotId,
            label: target.label,
            error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
          };
        }
      }
    });
    await Promise.all(workers);
    const done = accounts.filter(Boolean);
    sendJson(res, 200, {
      object: "gateway.account_extensions_disabled",
      accounts: done,
      disabledSkills: done.reduce((sum, a) => sum + (a.skills ?? 0), 0),
      disabledConnectors: done.reduce((sum, a) => sum + (a.connectors ?? 0), 0),
      failed: done.filter((a) => a.error).length,
    });
    return true;
  }

  return false;
}
