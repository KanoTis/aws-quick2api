import type http from "node:http";
import { tryHandleAdminAccountAgentRoutes } from "./admin/account-agent-routes.js";
import { tryHandleAdminAccountCloudRoutes } from "./admin/account-cloud-routes.js";
import { tryHandleAdminAccountRoutes } from "./admin/account-routes.js";
import { tryHandleAdminAccountExtensionRoutes } from "./admin/account-extension-routes.js";
import {
  assertAdminCsrf,
  tryHandleAdminAuthProtectedRoutes,
  tryHandleAdminAuthPublicRoutes,
} from "./admin/auth-routes.js";
import { tryHandleAdminClientKeyRoutes } from "./admin/client-key-routes.js";
import {
  tryHandleAdminLogsRoutes,
  tryHandlePublicTelemetryRoutes,
} from "./admin/logs-routes.js";
import { tryHandleAdminOAuthImportRoutes } from "./admin/oauth-import-routes.js";
import type { WebAdminContext } from "./admin/route-helpers.js";
import { tryHandleAdminSettingsRoutes } from "./admin/settings-routes.js";
import { tryHandleAdminUpgradeRoutes } from "./admin/upgrade-routes.js";

export type { WebAdminContext } from "./admin/route-helpers.js";

/**
 * Isolated Web Console & Management API handler (`src/web/admin-routes.ts`).
 * Completely decoupled from the core OpenAI / Claude protocol proxy pipeline (`src/server.ts`).
 * Can be disabled entirely via `ENABLE_DASHBOARD=false` for pure headless deployments.
 */
export async function tryHandleWebAdminRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  route: string,
  abortSignal: AbortSignal,
  ctx: WebAdminContext
): Promise<boolean> {
  assertAdminCsrf(req, route, ctx.adminAuth);

  if (await tryHandleAdminAuthPublicRoutes(req, res, route, ctx)) {
    return true;
  }

  if (await tryHandlePublicTelemetryRoutes(req, res, route, ctx)) {
    return true;
  }

  if (!route.startsWith("/v1/admin/")) {
    return false;
  }

  // All `/v1/admin/*` routes below require Admin Auth
  ctx.adminAuth.requireAdminAuth(req, ctx.extractClientCredential(req));

  if (await tryHandleAdminAuthProtectedRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminUpgradeRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminLogsRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminSettingsRoutes(req, res, route, abortSignal, ctx)) {
    return true;
  }
  if (await tryHandleAdminClientKeyRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminOAuthImportRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminAccountCloudRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminAccountAgentRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminAccountRoutes(req, res, route, ctx)) {
    return true;
  }
  if (await tryHandleAdminAccountExtensionRoutes(req, res, route, ctx)) {
    return true;
  }

  return false;
}
