import type { ModelSelection, QuickThinkingEffort, SDKModel } from "../aws-quick/types.js";
import { GatewayError } from "../core/types.js";

export const DEFAULT_MODEL = "quick-balanced";

/** Opt-in switch for the experimental task lane (see docs/task-lane-opus55.md). Default: disabled. */
export function isTaskLaneEnabled(runtimeOverride?: boolean): boolean {
  if (typeof runtimeOverride === "boolean") return runtimeOverride;
  return (process.env.TASK_LANE_ENABLED ?? "false").trim().toLowerCase() === "true";
}

/** Model ids that only work through the task lane (`scheduled-*` thread routing). */
export const TASK_LANE_MODEL_IDS = ["quick-opus55"] as const;

/**
 * Hide task-lane model ids from catalog output when the lane is disabled, so clients never
 * discover an opt-in task-stream model while the experimental lane is turned off.
 */
export function filterTaskLaneModels<T extends { id: string }>(models: T[], runtimeOverride?: boolean): T[] {
  if (isTaskLaneEnabled(runtimeOverride)) return models;
  const hidden = new Set<string>(TASK_LANE_MODEL_IDS);
  return models.filter((m) => !hidden.has(m.id));
}

export const AWS_QUICK_MODELS: SDKModel[] = [
  {
    id: "quick-fast",
    name: "AWS Quick Fast",
    displayName: "Quick Fast",
    description:
      "Fastest option for everyday tasks (dynamically routed by AWS Quick; historically Haiku-class — verify actual served model in Trace logs or live probes)",
    agentMode: "fast",
    thinkingEffort: "off",
    parameters: [],
  },
  {
    id: "quick-balanced",
    name: "AWS Quick Balanced",
    displayName: "Quick Balanced",
    description:
      "Balanced speed and depth (dynamically routed by AWS Quick; historically Sonnet-class — verify live model in Trace logs; supports reasoning)",
    agentMode: "balanced",
    thinkingEffort: "off",
    parameters: [{ id: "effort", values: ["off", "low", "medium", "high", "max"] }],
  },
  {
    id: "quick-balanced-think",
    name: "AWS Quick Balanced Think",
    displayName: "Quick Balanced Think",
    description:
      "Balanced mode with reasoning enabled by default (dynamically routed by AWS Quick; historically Sonnet-class — verify live model in Trace logs)",
    agentMode: "balanced",
    thinkingEffort: "medium",
    parameters: [{ id: "effort", values: ["low", "medium", "high", "max"] }],
  },
  {
    id: "quick-smart",
    name: "AWS Quick Smart",
    displayName: "Quick Smart",
    description:
      "Deeper reasoning and higher quality (dynamically routed by AWS Quick based on account tier and upstream policy — verify live model in Trace logs; supports reasoning)",
    agentMode: "smart",
    thinkingEffort: "off",
    parameters: [{ id: "effort", values: ["off", "low", "medium", "high", "max"] }],
  },
  {
    id: "quick-smart-think",
    name: "AWS Quick Smart Think",
    displayName: "Quick Smart Think",
    description:
      "Smart mode with high reasoning enabled by default (dynamically routed by AWS Quick based on account tier and upstream policy — verify live model in Trace logs)",
    agentMode: "smart",
    thinkingEffort: "high",
    parameters: [{ id: "effort", values: ["low", "medium", "high", "max"] }],
  },
  {
    id: "quick-advanced",
    name: "AWS Quick Advanced",
    displayName: "Quick Advanced",
    description:
      "Advanced mode with always-on deep reasoning (requires Advanced entitlement; actual served model is dynamically routed by AWS Quick)",
    agentMode: "advanced",
    thinkingEffort: "high",
    parameters: [{ id: "effort", values: ["low", "medium", "high", "max"] }],
  },
  // ---- Experimental Task Lane (`task_stream` scope via `scheduled-*` threads) --------
  // Opt-in (disabled by default via `TASK_LANE_ENABLED=false`). Uses `agent_mode: "smart"`
  // over AWS Quick's `task_stream` scope (`scheduled-<anchor-agent-id>--<suffix>`).
  // Historically routed to `us.anthropic.claude-opus-5-5` prior to AWS Quick's Dec 2026
  // routing change; actual served model is dynamically controlled by AWS Quick server-side
  // routing policy. Requires one visible scheduled anchor agent per OAuth account
  // (auto-created on demand).
  // Expose only `quick-opus55` in `/v1/models` (supports effort=low/medium/high/max server-side
  // reasoning); legacy `quick-opus55-think` is silently aliased to `quick-opus55` with `effort=high`.
  {
    id: "quick-opus55",
    name: "AWS Quick Scheduled Task Lane (Experimental)",
    displayName: "Quick Task Lane (Scheduled)",
    description:
      "Experimental scheduled task-stream lane (legacy ID quick-opus55; disabled by default). Historically routed to Opus 5.5 prior to AWS Quick's Dec 2026 routing change; actual served model is dynamically controlled by AWS Quick (verify in Trace logs or live probes). Supports effort=low/medium/high/max server-side reasoning.",
    agentMode: "smart",
    thinkingEffort: "off",
    lane: "task",
    parameters: [{ id: "effort", values: ["off", "low", "medium", "high", "max"] }],
  },
];

export async function listLiveModels(
  _apiKey: string,
  fetcher?: (key: string) => Promise<SDKModel[]>,
): Promise<SDKModel[]> {
  if (fetcher) return fetcher(_apiKey);
  return AWS_QUICK_MODELS;
}

function parseEffort(raw: unknown): QuickThinkingEffort | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const k = raw.trim().toLowerCase();
  if (k === "off" || k === "none" || k === "disabled" || k === "false") return "off";
  if (k === "low" || k === "minimal") return "low";
  if (k === "medium" || k === "mid") return "medium";
  if (k === "high") return "high";
  if (k === "xhigh" || k === "max") return "max";
  return undefined;
}

function stripModelPrefixes(input: string): { stripped: string; hadPrefix: boolean } {
  let s = input.trim();
  const before = s;
  while (true) {
    const next = s
      .replace(/^\[[^\]]+\][-_/]?/i, "")
      .replace(/^(?:amazon-quick|aws-quick|quick|aws|anthropic|openai)\//i, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  return { stripped: s, hadPrefix: s !== before };
}

const OPUS_55_CONDITIONAL_ALIAS_RE =
  /^(?:(?:us|eu|ap|global)\.)?(?:anthropic\.)?(?:claude[-_. ]?)?opus[-_. ]?5[-_. ]?5(?:-\d{8})?$/i;

function matchKnownModel(
  requestedModel: string | undefined,
  opts?: { taskLaneEnabled?: boolean },
): {
  found: SDKModel | undefined;
  bracketParams?: string;
  suffixEffort?: QuickThinkingEffort;
} {
  const raw = (requestedModel ?? "").trim();
  if (!raw) {
    return { found: AWS_QUICK_MODELS[1]! };
  }
  // Strip leading gateway/provider prefixes BEFORE bracket-param parsing so `[aws]-quick-smart` doesn't collide with `[effort=high]`
  const { stripped: strippedRaw, hadPrefix } = stripModelPrefixes(raw);
  if (!strippedRaw) {
    // Prefix-only strings such as `quick/` or `[aws]-` must NOT silently fall back to DEFAULT_MODEL
    return { found: hadPrefix ? undefined : AWS_QUICK_MODELS[1]! };
  }
  const match = /^([^\[]+?)(?:\[(.*)\])?$/.exec(strippedRaw);
  let baseRaw = (match?.[1] || strippedRaw).trim().toLowerCase();

  // Extract optional parenthesized effort e.g. `quick-smart(high)` or `claude-opus-5.5(max)`
  let suffixEffort: QuickThinkingEffort | undefined;
  const parenMatch = /\(([^)]+)\)$/.exec(baseRaw);
  if (parenMatch) {
    suffixEffort = parseEffort(parenMatch[1]);
    baseRaw = baseRaw.slice(0, parenMatch.index).trim();
  }

  let baseId = baseRaw;

  // Extract optional hyphenated effort suffix e.g. `claude-opus-5-5-high`, `quick-smart-low`, `quick-balanced-thinking`
  // Guard `gpt-max` / `gpt_max` so its `-max` model name token is never mis-stripped into `baseId = "gpt"`.
  let hadThinkAliasSuffix = false;
  if (!AWS_QUICK_MODELS.some((m) => m.id === baseId) && !/\bgpt[-_ ]?max$/i.test(baseId)) {
    const hypMatch = /^(.+?)-(off|none|disabled|low|medium|mid|high|xhigh|max|thinking|think)$/i.exec(baseId);
    if (hypMatch) {
      const suf = hypMatch[2]!.toLowerCase();
      const isThinkWord = suf === "thinking" || suf === "think";
      const parsed = isThinkWord ? "high" : parseEffort(suf);
      if (parsed) {
        suffixEffort = suffixEffort ?? parsed;
        baseId = hypMatch[1]!.trim();
        // Preserve `-think` catalog IDs (e.g. `claude-opus-4-6-think` -> `quick-smart-think`), while `-thinking`
        // (e.g. `[aws]-quick-smart-thinking`) acts as an explicit `thinkingEffort: "high"` modifier on the base model.
        if (suf === "think") hadThinkAliasSuffix = true;
      }
    }
  }

  // Backward-compatible silent alias: `quick-opus55-think` -> `quick-opus55` with `high` effort;
  // preserve dedicated `-think` catalog IDs when `-thinking` / `-think` suffix was stripped from `quick-smart` / `quick-balanced`.
  if (baseId === "quick-opus55-think") {
    baseId = "quick-opus55";
    suffixEffort = suffixEffort ?? "high";
  } else if (hadThinkAliasSuffix && baseId === "quick-smart") {
    baseId = "quick-smart-think";
  } else if (hadThinkAliasSuffix && baseId === "quick-balanced") {
    baseId = "quick-balanced-think";
  }

  // Map `auto` / `default` (including prefixed/effort variants like `quick/auto[effort=high]`)
  // to the actual default model (`quick-balanced`) so DISABLED_MODELS and sub-key allowlists cannot be bypassed.
  if (baseId === "auto" || baseId === "default") {
    return { found: AWS_QUICK_MODELS[1]!, bracketParams: match?.[2], suffixEffort };
  }

  const wantsThinkCatalog = hadThinkAliasSuffix || /think/i.test(baseId);
  const directMatch = AWS_QUICK_MODELS.find((m) => m.id === baseId);
  const conditionalOpus55Match =
    !directMatch && isTaskLaneEnabled(opts?.taskLaneEnabled) && OPUS_55_CONDITIONAL_ALIAS_RE.test(baseId)
      ? AWS_QUICK_MODELS.find((m) => m.id === "quick-opus55")
      : undefined;
  const codexOrOpenAiAliasMatch =
    !directMatch && !conditionalOpus55Match
      ? /^(?:codex-mini(?:-[a-z0-9._-]+)?|gpt-4o-mini(?:-\d{4}-\d{2}-\d{2})?|gpt-4\.1-(?:mini|nano)(?:-\d{4}-\d{2}-\d{2})?|gpt-5(?:\.\d+)?-(?:mini|nano)(?:-\d{4}-\d{2}-\d{2})?)$/i.test(
          baseId,
        )
        ? AWS_QUICK_MODELS.find((m) => m.id === "quick-fast")
        : /^(?:gpt-4o(?:-\d{4}-\d{2}-\d{2})?|gpt-4\.1(?:-\d{4}-\d{2}-\d{2})?|chatgpt-4o-latest)$/i.test(baseId)
          ? AWS_QUICK_MODELS.find((m) => m.id === (wantsThinkCatalog ? "quick-balanced-think" : "quick-balanced"))
          : /^(?:gpt-5(?:\.\d+)?-codex(?:-[a-z0-9._-]+)?|codex-latest|gpt-5(?:\.\d+)?(?:-\d{4}-\d{2}-\d{2}|-chat-latest|-pro)?|o3(?:-\d{4}-\d{2}-\d{2}|-mini|-pro)?|o4-mini(?:-\d{4}-\d{2}-\d{2})?)$/i.test(
              baseId,
            )
            ? AWS_QUICK_MODELS.find((m) => m.id === (wantsThinkCatalog ? "quick-smart-think" : "quick-smart"))
            : undefined
      : undefined;
  const aliasMatch =
    directMatch ??
    conditionalOpus55Match ??
    codexOrOpenAiAliasMatch ??
    (/advanced|\bgpt[-_ ]?max\b/i.test(baseId)
      ? AWS_QUICK_MODELS.find((m) => m.id === "quick-advanced")
      : /opus|fable|\bsmart\b|\bgpt[-_ ]?sol\b|sonnet[-_. ]?5(?![-_. ]?\d)/i.test(baseId)
        ? AWS_QUICK_MODELS.find((m) => m.id === (wantsThinkCatalog ? "quick-smart-think" : "quick-smart"))
        : /haiku|\bfast\b|\bgpt[-_ ]?luna\b/i.test(baseId)
          ? AWS_QUICK_MODELS.find((m) => m.id === "quick-fast")
          : /sonnet|\bbalanced\b|\bgpt[-_ ]?terra\b/i.test(baseId)
            ? AWS_QUICK_MODELS.find((m) => m.id === (wantsThinkCatalog ? "quick-balanced-think" : "quick-balanced"))
            : undefined);

  return { found: aliasMatch, bracketParams: match?.[2], suffixEffort };
}

/**
 * Resolves a requested model ID, provider prefix, or Claude alias (e.g. `quick/claude-opus-5-5-high`,
 * `[aws]-quick-advanced`) to its canonical `AWS_QUICK_MODELS` ID, or `null` if unknown.
 * Used by route-level `DISABLED_MODELS`, Sub-Key allowlist, and `assertModelExists` checks so
 * aliases work on public routes and prefixes can never bypass model restrictions.
 */
export function resolveKnownModelId(
  requestedModel: string | undefined,
  opts?: { taskLaneEnabled?: boolean },
): string | null {
  if (!requestedModel || !requestedModel.trim()) return null;
  return matchKnownModel(requestedModel, opts).found?.id ?? null;
}

export interface ResolvedModelSelection extends ModelSelection {
  /**
   * True when thinking effort was promoted solely by Claude Code's implicit default
   * `thinking: { type: "adaptive", display: "omitted" }` on a non-`-think` base model
   * (no explicit effort override in model ID or request body).
   */
  implicitAdaptiveOmitted?: boolean;
}

export function resolveModelSelection(
  requestedModel: string | undefined,
  body: Record<string, unknown> = {},
  _modelSchema?: SDKModel,
  opts?: { taskLaneEnabled?: boolean },
): { selection: ResolvedModelSelection; canonicalId: string } {
  const { found: matched, bracketParams, suffixEffort } = matchKnownModel(requestedModel, opts);
  if (!matched) {
    throw new GatewayError(`Model '${requestedModel}' not found.`, 404, "model_not_found", "model");
  }
  const found = matched;

  let explicitModelEffort: QuickThinkingEffort | undefined = suffixEffort;

  // Check bracket param e.g. quick-balanced[effort=high] (case-insensitive keys)
  if (bracketParams) {
    for (const part of bracketParams.split(",")) {
      const [rawK, v] = part.split("=").map((s) => s.trim());
      const k = rawK?.toLowerCase();
      if (k === "effort" || k === "thinking_effort") {
        const parsed = parseEffort(v);
        if (parsed) explicitModelEffort = parsed;
      }
    }
  }

  let effort: QuickThinkingEffort = explicitModelEffort ?? found.thinkingEffort;

  // Check OpenAI reasoning_effort / Responses reasoning.effort / Anthropic output_config.effort & thinking / Qwen enable_thinking
  const reasoningObj = body.reasoning && typeof body.reasoning === "object"
    ? (body.reasoning as { effort?: unknown })
    : undefined;
  const outputConfigObj = body.output_config && typeof body.output_config === "object"
    ? (body.output_config as { effort?: unknown })
    : undefined;
  const thinkingObj = body.thinking && typeof body.thinking === "object"
    ? (body.thinking as { type?: string; budget_tokens?: number; enabled?: boolean; display?: string })
    : undefined;
  // Honor client-supplied effort parameters transparently without silently suppressing
  // `thinking: { type: "adaptive", display: "omitted" }` or `output_config.effort`.
  const explicitBodyEffort =
    parseEffort(body.reasoning_effort) ||
    parseEffort(body.effort) ||
    parseEffort(reasoningObj?.effort) ||
    parseEffort(outputConfigObj?.effort);
  const thinkingDisabled =
    thinkingObj?.type === "disabled" ||
    thinkingObj?.enabled === false ||
    (typeof thinkingObj?.budget_tokens === "number" && thinkingObj.budget_tokens <= 0) ||
    body.thinking === false ||
    body.reasoning === false ||
    body.reasoning === null ||
    body.enable_thinking === false ||
    explicitModelEffort === "off";
  const implicitThinkingEffort: QuickThinkingEffort | undefined =
    thinkingObj?.type === "enabled" && !(typeof thinkingObj.budget_tokens === "number" && thinkingObj.budget_tokens <= 0)
      ? typeof thinkingObj.budget_tokens === "number" && thinkingObj.budget_tokens < 2048
        ? "low"
        : typeof thinkingObj.budget_tokens === "number" && thinkingObj.budget_tokens < 8192
          ? "medium"
          : typeof thinkingObj.budget_tokens === "number" && thinkingObj.budget_tokens >= 16384
            ? "max"
            : "high"
      : thinkingObj?.type === "adaptive"
        ? found.agentMode === "balanced"
          ? "medium"
          : "high"
        : body.enable_thinking === true
          ? found.agentMode === "balanced"
            ? "medium"
            : "high"
          : undefined;

  // Precedence:
  // 1) Explicit disable (`thinking.type="disabled"` / `enable_thinking=false`) -> `"off"`
  // 2) Explicit body effort (`output_config.effort` / `reasoning_effort` / `effort` / `reasoning.effort`)
  // 3) Explicit model ID effort (`quick-smart-max` / `quick-smart[effort=max]`) — never downgraded by
  //    generic client defaults like Claude Code's `thinking: { type: "adaptive" }` or `budget_tokens: 10000`
  // 4) Implicit thinking effort (`thinking.enabled` / `thinking.adaptive` / `enable_thinking=true`)
  // 5) Model default (`found.thinkingEffort`)
  const resolvedBodyEffort: QuickThinkingEffort | undefined = thinkingDisabled
    ? "off"
    : explicitBodyEffort ??
    (explicitModelEffort ? undefined : implicitThinkingEffort);

  if (resolvedBodyEffort && found.agentMode !== "fast") {
    effort = resolvedBodyEffort;
  }
  if (found.agentMode === "advanced" && effort === "off") {
    effort = "high";
  }

  const explicitThinkingEffort = Boolean(thinkingDisabled || explicitBodyEffort || explicitModelEffort);
  const effectiveThinkingEffort: QuickThinkingEffort = found.agentMode === "fast" ? "off" : effort;
  const implicitAdaptiveOmitted = Boolean(
    !thinkingDisabled &&
    !explicitBodyEffort &&
    !explicitModelEffort &&
    body.enable_thinking !== true &&
    found.thinkingEffort === "off" &&
    found.agentMode !== "fast" &&
    thinkingObj?.type === "adaptive" &&
    thinkingObj?.display === "omitted" &&
    effectiveThinkingEffort !== "off",
  );

  const taskLaneDisabled = !isTaskLaneEnabled(opts?.taskLaneEnabled);

  return {
    selection: {
      model: found.id,
      agentMode: found.agentMode,
      thinkingEffort: effectiveThinkingEffort,
      explicitThinkingEffort,
      ...(found.lane && !(found.lane === "task" && taskLaneDisabled) ? { lane: found.lane } : {}),
      ...(implicitAdaptiveOmitted ? { implicitAdaptiveOmitted: true } : {}),
    },
    canonicalId: found.id,
  };
}

const TASK_LANE_MODEL_SET: ReadonlySet<string> = new Set(TASK_LANE_MODEL_IDS);

export function resolveEffectiveCapabilityModelId(selection: {
  model?: string;
  lane?: string;
  agentMode: string;
  thinkingEffort?: string;
}): string {
  if (selection.lane === "task" || (selection.model && TASK_LANE_MODEL_SET.has(selection.model))) {
    return selection.model && TASK_LANE_MODEL_SET.has(selection.model) ? selection.model : "quick-opus55";
  }
  const thinkEnabled = Boolean(selection.thinkingEffort && selection.thinkingEffort !== "off");
  if (selection.agentMode === "fast") return "quick-fast";
  if (selection.agentMode === "balanced") return thinkEnabled ? "quick-balanced-think" : "quick-balanced";
  if (selection.agentMode === "smart") return thinkEnabled ? "quick-smart-think" : "quick-smart";
  if (selection.agentMode === "advanced") return "quick-advanced";
  return DEFAULT_MODEL;
}

export const DEFAULT_MODEL_CONTEXT_WINDOW = 1_000_000;
/** Live `turn_usage.context_window` for `us.anthropic.claude-haiku-5-5` (Quick Fast) is 1M tokens. */
export const FAST_MODEL_CONTEXT_WINDOW = 1_000_000;
/** Fixed release epoch for `/v1/models` entries so clients do not display `1970-01-01`. */
export const DEFAULT_MODEL_CREATED_UNIX = 1_740_000_000;

export function contextWindowForModel(modelId: string): number {
  const canonical = resolveKnownModelId(modelId) ?? modelId.trim().toLowerCase();
  return canonical === "quick-fast" ? FAST_MODEL_CONTEXT_WINDOW : DEFAULT_MODEL_CONTEXT_WINDOW;
}

export function formatOpenAiModelList(models: SDKModel[]): Array<{
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  name?: string;
  context_length: number;
  max_input_tokens: number;
}> {
  return models.map((m) => {
    const ctx = contextWindowForModel(m.id);
    return {
      id: m.id,
      object: "model",
      created: DEFAULT_MODEL_CREATED_UNIX,
      owned_by: "aws-quick",
      ...(m.displayName ? { name: m.displayName } : {}),
      context_length: ctx,
      max_input_tokens: ctx,
    };
  });
}
