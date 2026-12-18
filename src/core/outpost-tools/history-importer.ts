/**
 * Structured Conversation History Importer for AWS Quick `store/sessions`.
 *
 * Clean-room TypeScript implementation for `aws-quick2api`, building upon the publicly documented
 * AWS Quick `store/sessions/{id}/events/batch` event schema findings from
 * `Jinxuans/AWS-Quick2API` (MIT License).
 */

import crypto from "node:crypto";
import type { StructuredHistoryBlock, StructuredHistoryTurn } from "../types.js";
import { computeModelToolName } from "./tool-registry.js";

export type { StructuredHistoryBlock, StructuredHistoryTurn };

function deterministicId(prefix: string, threadId: string, seed: string): string {
  const hex = crypto.createHash("sha256").update(`${threadId}\0${seed}`, "utf8").digest("hex").slice(0, 32);
  return `${prefix}-${hex}`;
}

/**
 * Strips leading `<thinking>...</thinking>` blocks (and surrounding whitespace) from assistant prose
 * so imported history matches AWS Quick's clean assistant text projection.
 */
function stripLeadingThinkingBlocks(text: string): string {
  let out = text;
  while (true) {
    const trimmedStart = out.trimStart();
    const match = /^<thinking\b[^>]*>[\s\S]*?<\/thinking>\s*/i.exec(trimmedStart);
    if (!match) break;
    out = trimmedStart.slice(match[0].length);
  }
  return out.trim();
}

function formatToolResultContent(content: string, hasImages?: boolean): string {
  const trimmed = content ?? "";
  if (!hasImages) return trimmed;
  if (!trimmed.trim()) return "[image]";
  return `${trimmed}\n[image]`;
}

/**
 * Converts a validated structured conversation prefix into AWS Quick `store/sessions` event objects
 * (`message_user`, `message_assistant_start`, `tool_start`, `tool_arguments`,
 * `message_assistant_complete`, `tool_result`, `tool_result_projection`).
 *
 * Enforces AWS Quick's strict turn shape:
 * - Must be non-empty and start with a `user` turn (never with orphan `tool_result` blocks).
 * - Roles must strictly alternate (`user` -> `assistant` -> `user` -> ...).
 * - Every `tool_use` in an `assistant` turn must be answered by matching `tool_result` block(s)
 *   in the immediately following `user` turn (no unanswered trailing `tool_use`).
 * - Every `tool_result` in a `user` turn must match an open `tool_use` from the immediately
 *   preceding `assistant` turn.
 *
 * Returns `null` cleanly on any structural violation so the caller can smoothly fall back to
 * formatted prompt replay instead of failing with HTTP 400.
 */
export function buildQuickHistoryEvents(
  turns: readonly StructuredHistoryTurn[],
  threadId: string,
  deviceName: string,
): Record<string, unknown>[] | null {
  const cleanThreadId = (threadId || "").trim();
  const cleanDeviceName = (deviceName || "").trim();
  if (!cleanThreadId || !cleanDeviceName || !Array.isArray(turns) || turns.length === 0) {
    return null;
  }

  if (turns[0]?.role !== "user") {
    return null;
  }

  const events: Record<string, unknown>[] = [];

  const pushEvent = (kind: string, messageId: string, data: Record<string, unknown>): void => {
    const seed = `${events.length}:${kind}:${messageId}:${JSON.stringify(data)}`;
    events.push({
      id: deterministicId("evt", cleanThreadId, seed),
      type: kind,
      session_id: cleanThreadId,
      message_id: messageId,
      thread_id: null,
      root_group_id: null,
      server_sequence_number: null,
      data,
    });
  };

  // Pending tool_use map from the immediately preceding assistant turn:
  // toolUseId -> { modelToolName, assistantMsgId }
  let pendingToolUses = new Map<string, { modelToolName: string; assistantMsgId: string }>();

  for (let turnIdx = 0; turnIdx < turns.length; turnIdx += 1) {
    const turn = turns[turnIdx];
    if (!turn || !Array.isArray(turn.blocks) || turn.blocks.length === 0) {
      return null;
    }

    // Enforce strict role alternation.
    if (turnIdx > 0 && turns[turnIdx - 1]?.role === turn.role) {
      return null;
    }

    const turnMsgId = deterministicId("msg", cleanThreadId, `${turnIdx}:${JSON.stringify(turn)}`);

    if (turn.role === "user") {
      const toolResults: Array<Extract<StructuredHistoryBlock, { type: "tool_result" }>> = [];
      const textParts: string[] = [];

      for (const block of turn.blocks) {
        if (!block || typeof block !== "object") return null;
        if (block.type === "tool_use") {
          // User turns cannot contain tool_use blocks.
          return null;
        }
        if (block.type === "tool_result") {
          const toolUseId = typeof block.toolUseId === "string" ? block.toolUseId.trim() : "";
          if (!toolUseId) return null;
          toolResults.push(block);
        } else if (block.type === "text") {
          if (typeof block.text === "string" && block.text.length > 0) {
            textParts.push(block.text);
          }
        } else if (block.type === "image") {
          textParts.push("[image]");
        } else {
          return null;
        }
      }

      if (pendingToolUses.size > 0) {
        // Must answer all pending tool_use IDs from the preceding assistant turn.
        if (toolResults.length === 0) return null;
        const answered = new Set<string>();
        for (let rIdx = 0; rIdx < toolResults.length; rIdx += 1) {
          const tr = toolResults[rIdx]!;
          const tid = tr.toolUseId.trim();
          const pending = pendingToolUses.get(tid);
          if (!pending || answered.has(tid)) {
            return null;
          }
          answered.add(tid);
          const resultContent = formatToolResultContent(tr.content, tr.hasImages);
          const status = tr.isError ? "error" : "success";

          pushEvent("tool_result", pending.assistantMsgId, {
            tool_use_id: tid,
            tool_name: pending.modelToolName,
            result: resultContent,
            status,
          });

          pushEvent("tool_result_projection", pending.assistantMsgId, {
            tool_use_id: tid,
            tool_name: pending.modelToolName,
            result: resultContent,
            content: [{ text: resultContent }],
            status,
          });
        }
        if (answered.size !== pendingToolUses.size) {
          return null;
        }
        pendingToolUses = new Map();

        const extraUserText = textParts.join("\n").trim();
        if (extraUserText) {
          pushEvent("message_user", turnMsgId, {
            content: extraUserText,
            attachments: [],
          });
        }
      } else {
        // No pending tool uses — orphan tool_result blocks are invalid.
        if (toolResults.length > 0) return null;
        const userText = textParts.join("\n").trim();
        if (!userText) return null;
        pushEvent("message_user", turnMsgId, {
          content: userText,
          attachments: [],
        });
      }
      continue;
    }

    if (turn.role === "assistant") {
      if (pendingToolUses.size > 0) {
        // Preceding assistant's tool uses were never answered.
        return null;
      }

      const textParts: string[] = [];
      const toolUses: Array<Extract<StructuredHistoryBlock, { type: "tool_use" }>> = [];
      for (const block of turn.blocks) {
        if (!block || typeof block !== "object") return null;
        if (block.type === "tool_result") {
          // Assistant turns cannot contain tool_result blocks.
          return null;
        }
        if (block.type === "text") {
          if (typeof block.text === "string" && block.text.length > 0) {
            textParts.push(block.text);
          }
        } else if (block.type === "tool_use") {
          const id = typeof block.id === "string" ? block.id.trim() : "";
          const name = typeof block.name === "string" ? block.name.trim() : "";
          if (!id || !name || !block.input || typeof block.input !== "object" || Array.isArray(block.input)) {
            return null;
          }
          toolUses.push(block);
        } else if (block.type === "image") {
          textParts.push("[image]");
        } else {
          return null;
        }
      }

      const assistantText = stripLeadingThinkingBlocks(textParts.join("\n"));
      if (!assistantText && toolUses.length === 0) {
        return null;
      }

      pushEvent("message_assistant_start", turnMsgId, {});

      const nextPending = new Map<string, { modelToolName: string; assistantMsgId: string }>();
      for (let tIdx = 0; tIdx < toolUses.length; tIdx += 1) {
        const tu = toolUses[tIdx]!;
        const tid = tu.id.trim();
        if (nextPending.has(tid)) {
          // Duplicate tool_use id within the same assistant turn.
          return null;
        }
        const modelToolName = computeModelToolName(cleanDeviceName, tu.name.trim());
        nextPending.set(tid, { modelToolName, assistantMsgId: turnMsgId });

        pushEvent("tool_start", turnMsgId, {
          tool_use_id: tid,
          tool_name: modelToolName,
        });

        pushEvent("tool_arguments", turnMsgId, {
          tool_use_id: tid,
          arguments: tu.input,
        });
      }

      pushEvent("message_assistant_complete", turnMsgId, {
        full_content: assistantText,
      });

      pendingToolUses = nextPending;
      continue;
    }

    return null;
  }

  // Unanswered trailing tool_use violates AWS Quick's store/sessions invariant.
  if (pendingToolUses.size > 0) {
    return null;
  }

  return events.length > 0 ? events : null;
}
