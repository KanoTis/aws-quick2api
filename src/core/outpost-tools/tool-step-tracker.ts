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

function readOffloadSessionIdFromQuickwork(container: Record<string, unknown> | null): string | undefined {
  if (!container) return undefined;
  const qw = asRecord(container._quickwork);
  if (!qw) return undefined;
  const sid = qw.offload_session_id ?? qw.offloadSessionId;
  return typeof sid === "string" && sid.trim() ? sid.trim() : undefined;
}

/**
 * Extracts `_quickwork.offload_session_id` from an inbound `tool_call` payload so callers can
 * strictly enforce multi-tenant session ownership before dispatching any tool execution.
 *
 * Checks both:
 * - `payload.arguments._quickwork.offload_session_id`
 * - `payload.arguments.params._quickwork.offload_session_id`
 */
export function extractOffloadSessionId(payload: Record<string, unknown>): string | undefined {
  const argsObj = asRecord(payload.arguments);
  if (argsObj) {
    const direct = readOffloadSessionIdFromQuickwork(argsObj);
    if (direct) return direct;

    const paramsObj = asRecord(argsObj.params);
    const fromParams = readOffloadSessionIdFromQuickwork(paramsObj);
    if (fromParams) return fromParams;
  }

  const topQw = readOffloadSessionIdFromQuickwork(payload);
  if (topQw) return topQw;

  const directField = payload.offload_session_id ?? payload.offloadSessionId;
  return typeof directField === "string" && directField.trim() ? directField.trim() : undefined;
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
    const clean = (toolId || "").trim();
    if (clean) {
      this.announced.add(clean);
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
