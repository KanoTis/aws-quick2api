/**
 * Native Outpost Tool Step Tracker, Preload Skill Watcher & Offload Session Extractor.
 *
 * Clean-room TypeScript implementation for `aws-quick2api`, building upon the publicly documented
 * AWS Quick `aqe_preload_complete`, `toolStep`, and `_quickwork.offload_session_id` protocol
 * findings from `Jinxuans/AWS-Quick2API` (MIT License).
 */

import type { NormalizedToolCall } from "../types.js";

function asRecord(val: unknown): Record<string, unknown> | null {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export interface ExtractedQuickworkMetadata {
  offloadSessionId?: string;
  outpostId?: string;
}

function readQuickworkFields(container: Record<string, unknown> | null): ExtractedQuickworkMetadata {
  if (!container) return {};
  const qw = asRecord(container._quickwork);
  if (!qw) return {};
  const rawSid = qw.offload_session_id ?? qw.offloadSessionId;
  const rawOutpost = qw.outpost_id ?? qw.outpostId;
  return {
    ...(typeof rawSid === "string" && rawSid.trim() ? { offloadSessionId: rawSid.trim() } : {}),
    ...(typeof rawOutpost === "string" && rawOutpost.trim() ? { outpostId: rawOutpost.trim() } : {}),
  };
}

/**
 * Extracts `_quickwork` ownership metadata (`offload_session_id` and `outpost_id`) across
 * `payload.arguments`, `payload.params`, `payload.input`, nested MCP action wrappers, and
 * top-level `payload._quickwork` (supporting both plain objects and stringified JSON).
 */
export function extractQuickworkMetadata(payload: Record<string, unknown>): ExtractedQuickworkMetadata {
  let offloadSessionId: string | undefined;
  let outpostId: string | undefined;

  const absorb = (meta: ExtractedQuickworkMetadata) => {
    if (!offloadSessionId && meta.offloadSessionId) offloadSessionId = meta.offloadSessionId;
    if (!outpostId && meta.outpostId) outpostId = meta.outpostId;
  };

  const inspectEnvelope = (rawContainer: unknown, depth = 0) => {
    const obj = asRecord(rawContainer);
    if (!obj) return;
    absorb(readQuickworkFields(obj));
    if (depth >= 2) return;
    for (const subKey of ["params", "arguments", "input", "parameters"] as const) {
      if (Object.prototype.hasOwnProperty.call(obj, subKey)) {
        inspectEnvelope(obj[subKey], depth + 1);
      }
    }
  };

  inspectEnvelope(payload.arguments, 0);
  inspectEnvelope(payload.params, 0);
  inspectEnvelope(payload.input, 0);
  inspectEnvelope(payload.parameters, 0);
  absorb(readQuickworkFields(payload));

  if (!offloadSessionId) {
    const directSid = payload.offload_session_id ?? payload.offloadSessionId;
    if (typeof directSid === "string" && directSid.trim()) {
      offloadSessionId = directSid.trim();
    }
  }
  if (!outpostId) {
    const directOid = payload.outpost_id ?? payload.outpostId;
    if (typeof directOid === "string" && directOid.trim()) {
      outpostId = directOid.trim();
    }
  }

  return {
    ...(offloadSessionId ? { offloadSessionId } : {}),
    ...(outpostId ? { outpostId } : {}),
  };
}

/**
 * Extracts `_quickwork.offload_session_id` from an inbound `tool_call` payload so callers can
 * strictly enforce multi-tenant session ownership before dispatching any tool execution.
 *
 * Inspects `payload.arguments`, `payload.params`, `payload.input`, and top-level `payload._quickwork`
 * (including stringified JSON envelopes).
 */
export function extractOffloadSessionId(payload: Record<string, unknown>): string | undefined {
  return extractQuickworkMetadata(payload).offloadSessionId;
}

export type PreloadSkillStatus = "pending" | "confirmed" | "failed";

const MODEL_OUTPUT_FRAME_TYPES: ReadonlySet<string> = new Set([
  "text_delta",
  "thinking_delta",
  "tool_start",
  "tool_call",
  "text_complete",
  "message_complete",
]);

/**
 * Watches for AWS Quick's `aqe_preload_complete` acknowledgement on cold/fresh native outpost turns.
 *
 * If the model begins generating (`text_delta`, `thinking_delta`, `tool_start`, `tool_call`,
 * `text_complete`, `message_complete`) before `aqe_preload_complete` confirms `client_tools`,
 * or if `aqe_preload_complete` reports `success: false`, transitions to `"failed"` so the runner
 * can cleanly retry with a fresh `outpostId` before yielding any output downstream.
 */
export class PreloadSkillWatcher {
  private readonly enabled: boolean;
  private readonly expectedSkill: string;
  private status: PreloadSkillStatus;

  constructor(enabled = true, expectedSkill = "client_tools") {
    this.enabled = enabled;
    this.expectedSkill = expectedSkill;
    this.status = enabled ? "pending" : "confirmed";
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isPending(): boolean {
    return this.status === "pending";
  }

  getStatus(): PreloadSkillStatus {
    return this.status;
  }

  onFrame(evType: string, payload: Record<string, unknown>): PreloadSkillStatus {
    if (!this.enabled || this.status !== "pending") {
      return this.status;
    }

    const normType = (evType || "").trim().toLowerCase();
    if (normType === "aqe_preload_complete") {
      const rawSkill = payload.skill ?? payload.skill_name ?? payload.skillName;
      const skill = typeof rawSkill === "string" ? rawSkill.trim() : "";
      const matchesSkill = !skill || skill === this.expectedSkill;
      if (matchesSkill) {
        if (payload.success === true) {
          this.status = "confirmed";
          return "confirmed";
        }
        if (payload.success === false) {
          this.status = "failed";
          return "failed";
        }
      }
      return "pending";
    }

    if (MODEL_OUTPUT_FRAME_TYPES.has(normType)) {
      this.status = "failed";
      return "failed";
    }

    return "pending";
  }
}

/**
 * Coordinates parallel native client tool-call collection within a single model generation step.
 *
 * AWS Quick announces model-selected tools via `tool_start` / `tool_arguments`, concludes LLM
 * generation with `turn_usage`, and dispatches each client tool call via `tool_call`.
 * `isStepComplete()` becomes true only once generation is done (`turn_usage`) AND all announced
 * calls (at least 1) have been dispatched via `tool_call`.
 */
export class NativeToolStepTracker {
  private readonly announced = new Set<string>();
  private readonly dispatched: NormalizedToolCall[] = [];
  private readonly dispatchedIds = new Set<string>();
  private open = true;

  announce(toolId: string): void {
    if (!this.open && this.dispatched.length === 0 && this.announced.size === 0) {
      this.open = true;
    }
    const clean = (toolId || "").trim();
    if (clean) {
      this.announced.add(clean);
    }
  }

  /**
   * Re-opens generation tracking after an intermediate cloud-tool sub-step (`file_read` on spilled
   * tool output or `web_search`) completed without any native client tool announcements or dispatches,
   * preventing Step 2's parallel native client tool calls from finalizing prematurely on call #1.
   */
  reopenIfNoNativeCalls(): void {
    if (this.dispatched.length === 0 && this.announced.size === 0) {
      this.open = true;
    }
  }

  hasAnnounced(toolId: string): boolean {
    const clean = (toolId || "").trim();
    return Boolean(clean && this.announced.has(clean));
  }

  markGenerationDone(): void {
    this.open = false;
  }

  isGenerationDone(): boolean {
    return !this.open;
  }

  recordDispatched(call: NormalizedToolCall): boolean {
    if (!call.id || this.dispatchedIds.has(call.id)) {
      return false;
    }
    this.dispatchedIds.add(call.id);
    this.dispatched.push(call);
    return true;
  }

  isStepComplete(): boolean {
    return !this.open && this.dispatched.length > 0 && this.dispatched.length >= Math.max(1, this.announced.size);
  }

  hasDispatched(): boolean {
    return this.dispatched.length > 0;
  }

  getDispatched(): readonly NormalizedToolCall[] {
    return this.dispatched;
  }

  getAnnouncedCount(): number {
    return this.announced.size;
  }

  reset(): void {
    this.announced.clear();
    this.dispatched.length = 0;
    this.dispatchedIds.clear();
    this.open = true;
  }
}
