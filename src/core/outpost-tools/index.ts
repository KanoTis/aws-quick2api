/**
 * Public barrel for the Native `putOutpost` MCP Tool Engine.
 */

export {
  buildToolWireAlias,
  computeModelToolName,
  deriveOutpostDeviceName,
  MAX_NATIVE_OUTPOST_TOOLS,
  MAX_OUTPOST_TOOL_DESCRIPTION_CHARS,
  MAX_ROUTING_OVERFLOW_NOTES_BYTES,
  NATIVE_CLIENT_CONNECTOR_NAME,
  NATIVE_PRELOAD_SKILLS,
  NativeOutpostToolRegistry,
  unwrapToolCallArguments,
  type OutpostCapabilityPayload,
  type OutpostCapabilityToolSpec,
} from "./tool-registry.js";

export {
  extractOffloadSessionId,
  extractQuickworkMetadata,
  NativeToolStepTracker,
  PreloadSkillWatcher,
  type ExtractedQuickworkMetadata,
  type PreloadSkillStatus,
} from "./tool-step-tracker.js";

export {
  buildQuickHistoryEvents,
  type StructuredHistoryBlock,
  type StructuredHistoryTurn,
} from "./history-importer.js";

export {
  MAX_CONCURRENT_NATIVE_RUNS_PER_SLOT,
  MAX_PARKED_NATIVE_SESSIONS_PER_SLOT,
  NATIVE_PARKED_IDLE_TTL_MS,
  NATIVE_PARKED_PING_MS,
  NATIVE_PARKED_TOKEN_REFRESH_MS,
  NativeOutpostSessionPool,
  type BorrowForToolResultsOptions,
  type NativeOutpostSession,
  type NativeOutpostSessionPoolOptions,
  type ParkNativeOutpostSessionOptions,
} from "./outpost-session-pool.js";

export {
  classifyOutpostRecord,
  DEFAULT_JANITOR_FIRST_RUN_MS,
  DEFAULT_JANITOR_INTERVAL_MS,
  DEFAULT_JANITOR_RATE_LIMIT_MS,
  isRemovableOfflineOutpost,
  OFFLINE_OUTPOST_MIN_AGE_MS,
  OutpostJanitor,
  type OutpostJanitorAccount,
  type OutpostJanitorOptions,
  type OutpostJanitorSweepSummary,
  type OutpostKind,
} from "./outpost-janitor.js";

export {
  fitToolResultFrame,
  MAX_TOOL_RESULT_FRAME_BYTES,
  runNativeOutpostTurn,
  type NativeOutpostApiOverrides,
  type NativeRecoveryEventTag,
  type RunNativeOutpostTurnParams,
  type ToolResultFramePayload,
} from "./native-turn-runner.js";
