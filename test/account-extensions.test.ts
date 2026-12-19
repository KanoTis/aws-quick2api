import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildConnectorDenyPayload } from "../src/aws-quick/account-extensions.js";

/**
 * Mirrors what the Connections tab sends when a switch goes off (captured live from quick.aws.com):
 * `permissions/batch-update` with `scope:"USER"` and one policy per connector.
 */
describe("account extensions connector deny payload", () => {
  const scopeId = "arn:aws:quicksight::123:user-internal/idc/x";

  it("defaults to the _ALL pseudo action with a DENY cedar policy", () => {
    const payload = buildConnectorDenyPayload(["core_tools"], scopeId) as {
      scope: string;
      connectorPolicies: Record<string, Array<Record<string, unknown>>>;
    };
    assert.equal(payload.scope, "USER");
    const [policy] = payload.connectorPolicies.core_tools;
    assert.equal(policy.actionId, "_ALL");
    assert.equal(policy.preferenceValue, "ALWAYS_DENY");
    assert.equal(policy.enabled, false);
    assert.equal(policy.surface, "WEB");
    assert.equal(policy.scopeId, scopeId);
    assert.deepEqual(policy.cedarPolicies, [
      { cedar: "forbid(principal, action, resource);", behavior: "DENY" },
    ]);
  });

  it("emits one policy per resolved action when the tool map is known", () => {
    const actions = new Map([["marketplace_plugin_builder", new Set(["create_plugin_draft", "update_draft"])]]);
    const payload = buildConnectorDenyPayload(["marketplace_plugin_builder"], scopeId, actions) as {
      connectorPolicies: Record<string, Array<Record<string, unknown>>>;
    };
    assert.deepEqual(
      payload.connectorPolicies.marketplace_plugin_builder.map((p) => p.actionId),
      ["create_plugin_draft", "update_draft"],
    );
    assert.ok(payload.connectorPolicies.marketplace_plugin_builder.every((p) => p.preferenceValue === "ALWAYS_DENY"));
  });

  it("falls back to _ALL when the connector resolved no actions", () => {
    const payload = buildConnectorDenyPayload(["skills"], scopeId, new Map()) as {
      connectorPolicies: Record<string, Array<Record<string, unknown>>>;
    };
    assert.deepEqual(payload.connectorPolicies.skills.map((p) => p.actionId), ["_ALL"]);
  });
});
