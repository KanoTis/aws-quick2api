import net from "node:net";
import { recordUpstreamAnomaly } from "../../services/upstream-anomalies.js";
import { isPrivateOrReservedIpv4Literal, isPrivateOrReservedIpv6Literal } from "../../utils/ip-safety.js";
import type { QuickAttachment } from "../media-utils.js";
import { GatewayError } from "../types.js";

export interface ThreadAttachmentRef {
  kind: "image" | "file";
  name: string;
  /** Exact upstream workspace serverPath returned by `files/upload/{threadId}` (when S3-uploaded). */
  path?: string;
}

export type CloudToolBlockReasonKind =
  | "sandbox_tool"
  | "path_violation"
  | "unverified_result"
  | "intermediate_chunk";

export type CloudToolBlockedError = GatewayError & {
  retryablePlainChat?: boolean;
  cloudToolName?: string;
  reasonKind?: CloudToolBlockReasonKind;
};

export function createCloudToolBlockedError(params: {
  toolName?: string;
  reason: string;
  reasonKind: CloudToolBlockReasonKind;
  retryablePlainChat?: boolean;
}): CloudToolBlockedError {
  const err = new GatewayError(params.reason, 403, "cloud_tool_blocked") as CloudToolBlockedError;
  err.retryablePlainChat = Boolean(params.retryablePlainChat);
  if (params.toolName) err.cloudToolName = params.toolName;
  err.reasonKind = params.reasonKind;
  return err;
}

/**
 * Sanitizes a client-supplied attachment filename to a single safe basename with no path separators,
 * traversal segments (`..`), glob/shell metacharacters (`*`, `?`, `[`, `]`, `$`, etc.), leading dot/dash
 * flag prefixes, or control characters. Preserves Unicode letters/digits and valid file extensions
 * (e.g. `report..v2.pdf` -> `report.v2.pdf`, `*.txt` -> `attached_file.txt`, `..hidden.png` -> `attached_file`).
 */
export function sanitizeAttachmentFilename(raw: string | undefined, fallback = "attached_file"): string {
  const cleaned = String(raw || "")
    .replace(/\0/g, "")
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .trim();
  if (!cleaned) return fallback;
  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  const last = (segments[segments.length - 1] || "").trim();
  if (!last || last === "." || last === ".." || last.startsWith("..")) {
    return fallback;
  }
  // Collapse internal `..+` (e.g. `report..v2.pdf` -> `report.v2.pdf`) and replace glob/shell/whitespace
  // metacharacters with `_`, while keeping Unicode letters/digits and safe filename punctuation.
  const collapsed = last.replace(/\.{2,}/g, ".").replace(/[^\p{L}\p{N}._-]+/gu, "_");
  const stripped = collapsed.replace(/^[._-]+/, "").replace(/_+/g, "_").trim();
  if (!stripped) return fallback;

  // If the entire stem before an extension disappeared (e.g. `*.txt` -> `.txt` -> `txt`? No: `_.txt` -> stripped -> `txt` wait:
  // preserve extension when input had an explicit `.ext` after only metacharacters like `*.txt` or `---.pdf`).
  const hadEmptyStemWithExt = /^[._-]+(\.[A-Za-z0-9]{1,16})$/.exec(collapsed);
  if (hadEmptyStemWithExt) {
    const ext = hadEmptyStemWithExt[1]!;
    const fallbackStem = fallback.replace(/\.[^.]+$/, "") || "attached_file";
    return `${fallbackStem}${ext}`.slice(0, 180);
  }

  return stripped.slice(0, 180);
}

export function extractThreadAttachmentRefs(attachments: readonly QuickAttachment[]): ThreadAttachmentRef[] {
  const refs: ThreadAttachmentRef[] = [];
  const seen = new Set<string>();
  for (const att of attachments) {
    if (!att || typeof att !== "object") continue;
    const kind: "image" | "file" = att.type === "image" ? "image" : "file";
    const fallback = kind === "image" ? "image_1.png" : "attached_file";
    const rawPath = "path" in att && typeof att.path === "string" ? att.path.trim() : "";
    const safePath = rawPath && !containsUnsafePathSyntax(rawPath) ? normalizeSafeRelativeOrAbsPath(rawPath) : undefined;
    // Prefer the canonical basename returned by AWS `files/upload/{threadId}` when present so client-supplied
    // filenames can never widen the allowlist beyond what AWS actually stored on disk.
    const serverBasename = safePath ? safePath.split("/").filter(Boolean).pop() : undefined;
    const name = serverBasename
      ? sanitizeAttachmentFilename(serverBasename, sanitizeAttachmentFilename(att.name, fallback))
      : sanitizeAttachmentFilename(att.name, fallback);
    const dedupeKey = `${kind}:${name.toLowerCase()}:${(safePath || "").toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    refs.push({
      kind,
      name,
      ...(safePath ? { path: safePath } : {}),
    });
  }
  return refs;
}

const MAX_THREAD_ATTACHMENT_REFS = 256;

export function mergeThreadAttachmentRefs(
  prior: readonly ThreadAttachmentRef[] | undefined,
  current: readonly ThreadAttachmentRef[] | undefined,
): ThreadAttachmentRef[] {
  const normalizeRef = (item: ThreadAttachmentRef): { key: string; ref: ThreadAttachmentRef } | null => {
    if (!item || typeof item.name !== "string") return null;
    const fallback = item.kind === "image" ? "image_1.png" : "attached_file";
    const safePath =
      item.path && !containsUnsafePathSyntax(item.path)
        ? normalizeSafeRelativeOrAbsPath(item.path)
        : undefined;
    const serverBasename = safePath ? safePath.split("/").filter(Boolean).pop() : undefined;
    const name = serverBasename
      ? sanitizeAttachmentFilename(serverBasename, sanitizeAttachmentFilename(item.name, fallback))
      : sanitizeAttachmentFilename(item.name, fallback);
    const key = `${item.kind}:${name.toLowerCase()}:${(safePath || "").toLowerCase()}`;
    return { key, ref: { kind: item.kind, name, ...(safePath ? { path: safePath } : {}) } };
  };

  // Prioritize current turn's attachments first, then keep the most-recent prior entries up to
  // MAX_THREAD_ATTACHMENT_REFS so long warm sessions (>64 cumulative uploads) never evict fresh files.
  const seen = new Set<string>();
  const keptCurrent: ThreadAttachmentRef[] = [];
  if (current) {
    for (const item of current) {
      const norm = normalizeRef(item);
      if (!norm || seen.has(norm.key)) continue;
      seen.add(norm.key);
      keptCurrent.push(norm.ref);
      if (keptCurrent.length >= MAX_THREAD_ATTACHMENT_REFS) return keptCurrent;
    }
  }
  const keptPriorRev: ThreadAttachmentRef[] = [];
  const remainingBudget = MAX_THREAD_ATTACHMENT_REFS - keptCurrent.length;
  if (prior && remainingBudget > 0) {
    for (let i = prior.length - 1; i >= 0; i -= 1) {
      const norm = normalizeRef(prior[i]!);
      if (!norm || seen.has(norm.key)) continue;
      seen.add(norm.key);
      keptPriorRev.push(norm.ref);
      if (keptPriorRev.length >= remainingBudget) break;
    }
  }
  keptPriorRev.reverse();
  return [...keptPriorRev, ...keptCurrent];
}

/** Harmless stateless read-only utility tools built into AWS Quick (zero filesystem, workspace, or network access). */
const HARMLESS_READONLY_UTILITY_TOOLS: ReadonlySet<string> = new Set([
  "get_current_time",
  "convert_timezone",
  "convert_time",
]);

/** Public internet web-search tools (AWS Nexo provider; zero access to workspace files or spaces). */
const PUBLIC_WEB_SEARCH_TOOLS: ReadonlySet<string> = new Set([
  "web_search",
  "search_web",
]);

/** Web fetch tools allowed ONLY when native web search is enabled AND target URL passes public http(s) audit. */
const WEB_FETCH_TOOLS: ReadonlySet<string> = new Set([
  "web_fetch",
  "fetch_url",
  "url_fetch",
]);

/** Returns true when `toolName` is one of AWS Quick's built-in web-fetch tools (`url_fetch`/`web_fetch`/`fetch_url`). */
export function isCloudWebFetchTool(toolName: string | undefined): boolean {
  const norm = (toolName || "").trim().toLowerCase();
  return Boolean(norm && WEB_FETCH_TOOLS.has(norm));
}

const CLIENT_WEB_FETCH_TOOL_NAME_RE =
  /^(?:web[_-]?fetch|fetch[_-]?url|url[_-]?fetch|fetch|http[_-]?fetch|fetch[_-]?webpage|read[_-]?url[_-]?content|browse[_-]?url)$/i;

/**
 * Detects whether the client declared its own WebFetch-class tool (e.g. Claude Code's `WebFetch`,
 * `fetch_url`, `read_url_content`, `mcp__fetch__fetch`), intentionally excluding unrelated tools
 * like `git_fetch`. Used to prefer `fast_cloud_hijack_retry` before streaming text starts.
 */
export function hasClientWebFetchTool(tools: ReadonlyArray<{ name?: string }> | undefined): boolean {
  if (!tools || tools.length === 0) return false;
  for (const t of tools) {
    const raw = (t?.name || "").trim();
    if (!raw) continue;
    const base = raw.startsWith("mcp__") ? raw.slice(raw.lastIndexOf("__") + 2) : raw;
    if (CLIENT_WEB_FETCH_TOOL_NAME_RE.test(base)) return true;
  }
  return false;
}

/** Single source of truth for cloud web-search + web-fetch tool names (reused by `tool-bridge/schema-budget.ts`). */
export const CLOUD_WEB_TOOL_NAMES: readonly string[] = [
  ...PUBLIC_WEB_SEARCH_TOOLS,
  ...WEB_FETCH_TOOLS,
];

const LOAD_TOOLS_ARG_KEYS: ReadonlySet<string> = new Set([
  "tool_names",
  "names",
  "tools",
]);

const LOAD_SKILL_ARG_KEYS: ReadonlySet<string> = new Set([
  "name",
  "skill",
  "skill_name",
]);

const URL_ARG_KEYS: ReadonlySet<string> = new Set([
  "url",
  "urls",
  "uri",
  "uris",
  "href",
  "link",
  "target",
  "endpoint",
  "webpage_url",
  "page_url",
]);

/** Read-only image inspection tools permitted ONLY when this thread carries image/document attachments AND path passes audit. */
export const IMAGE_ATTACHMENT_TOOLS: ReadonlySet<string> = new Set([
  "file_read_image",
]);

/** Read-only file/document inspection tools permitted ONLY when this thread carries file attachments AND path passes audit. */
export const FILE_ATTACHMENT_TOOLS: ReadonlySet<string> = new Set([
  "file_read",
  "file_read_pdf",
  "file_get_page_raster",
  "file_get_pages_raster",
  "render_slides_for_inspection",
  "file_read_docx",
  "file_read_pptx",
  "ripgrep",
]);

/** Metadata-only file type inspection permitted when this thread carries any image or file attachment AND path passes audit. */
export const ANY_ATTACHMENT_META_TOOLS: ReadonlySet<string> = new Set([
  "file_type",
]);

/** Unified set of all read-only cloud attachment inspection tools (single source of truth). */
export const CLOUD_ATTACHMENT_READ_TOOLS: ReadonlySet<string> = new Set([
  ...IMAGE_ATTACHMENT_TOOLS,
  ...FILE_ATTACHMENT_TOOLS,
  ...ANY_ATTACHMENT_META_TOOLS,
]);

const PATH_ARG_KEYS: ReadonlySet<string> = new Set([
  "path",
  "paths",
  "file_path",
  "filepath",
  "file",
  "files",
  "filename",
  "file_name",
  "image_path",
  "pdf_path",
  "document_path",
  "target",
  "uri",
  "url",
  "dir",
  "directory",
  "folder",
  "root",
  "cwd",
  "base_dir",
  "search_path",
  "search_paths",
]);

/** Pure content-search regex/query keys for `ripgrep` (safe to contain `../` or `/etc/` when target `path` is single-file locked). */
const RIPGREP_PATTERN_ARG_KEYS: ReadonlySet<string> = new Set([
  "pattern",
  "patterns",
  "regex",
  "query",
  "search",
  "text",
]);

/** Symlink/ignore-bypass boolean flags forbidden on `ripgrep`. */
const RIPGREP_FORBIDDEN_BOOL_FLAGS: ReadonlySet<string> = new Set([
  "follow",
  "follow_symlinks",
  "followsymlinks",
  "no_ignore",
  "noignore",
]);

const DEFAULT_AUDIT_KEY = "__default__";

export function isSafePublicFetchUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\0\r\n\x00-\x1f\x7f]/.test(trimmed)) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const rawHost = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  let hostEnd = rawHost.length;
  while (hostEnd > 0 && rawHost.charCodeAt(hostEnd - 1) === 46) {
    hostEnd -= 1;
  }
  const host = hostEnd === rawHost.length ? rawHost : rawHost.slice(0, hostEnd);
  if (!host) return false;
  if (net.isIPv4(host)) return !isPrivateOrReservedIpv4Literal(host);
  if (net.isIPv6(host)) return !isPrivateOrReservedIpv6Literal(host);
  if (
    host === "localhost" ||
    host === "metadata" ||
    host === "instance-data" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".localdomain") ||
    !host.includes(".")
  ) {
    return false;
  }
  return true;
}

function containsUnsafePathSyntax(raw: string): boolean {
  if (!raw || /[\0\r\n\x00-\x1f\x7f]/.test(raw)) return true;
  if (raw.includes("\\")) return true;
  if (/[*?[\]{}$`'"|;&<>]/.test(raw)) return true;
  if (/%2e|%2f|%5c|%00/i.test(raw)) return true;
  if (raw.includes("~")) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^qw-file:\/\//i.test(raw)) {
    return true;
  }
  const stripped = raw.replace(/^qw-file:\/\//i, "");
  const segments = stripped.split("/");
  for (const seg of segments) {
    if (seg === "..") return true;
  }
  return false;
}

function normalizeSafeRelativeOrAbsPath(raw: string): string {
  let s = raw.trim().replace(/^qw-file:\/\//i, "");
  s = s.replace(/\/{2,}/g, "/");
  while (s.startsWith("./")) {
    s = s.slice(2);
  }
  if (s.length > 1 && s.endsWith("/")) {
    s = s.slice(0, -1);
  }
  return s;
}

const CONTAINER_SESSION_ATTACHED_RE =
  /^\/(?:outposts\/backend\/)?data\/s3files\/users\/[a-zA-Z0-9_-]+\/sessions\/([a-zA-Z0-9_-]+)\/(?:workspace\/)?attached_files\/([^/]+)$/;

const CONTAINER_SESSION_ATTACHED_DIR_RE =
  /^\/(?:outposts\/backend\/)?data\/s3files\/users\/[a-zA-Z0-9_-]+\/sessions\/([a-zA-Z0-9_-]+)\/(?:workspace\/)?attached_files\/?$/;

const CONTAINER_CWD_ATTACHED_RE =
  /^\/outposts\/backend\/(?:workspace\/)?attached_files\/([^/]+)$/;

const CONTAINER_CWD_ATTACHED_DIR_RE =
  /^\/outposts\/backend\/(?:workspace\/)?attached_files\/?$/;

const CONTAINER_SESSION_RASTER_RE =
  /^\/(?:outposts\/backend\/)?data\/s3files\/users\/[a-zA-Z0-9_-]+\/sessions\/([a-zA-Z0-9_-]+)\/(.+\.(?:png|jpe?g|webp))$/i;

function isPathAllowedForThread(
  rawPath: string,
  toolName: string,
  attachments: readonly ThreadAttachmentRef[],
  dynamicRasterPaths: ReadonlySet<string>,
  ownThreadIds: ReadonlySet<string>,
): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed || containsUnsafePathSyntax(trimmed)) return false;
  const normalized = normalizeSafeRelativeOrAbsPath(trimmed);
  if (!normalized || normalized === "." || normalized === "/") return false;

  // Reject any leftover `.` or `..` segment inside the path
  const segs = normalized.split("/").filter(Boolean);
  if (segs.length === 0 || segs.some((s) => s === "." || s === "..")) return false;

  const allowedNames = new Set<string>();
  const allowedExactPaths = new Set<string>();
  for (const ref of attachments) {
    allowedNames.add(ref.name);
    if (ref.path) {
      allowedExactPaths.add(ref.path);
    }
  }

  // 1. Exact match against upstream serverPath returned by `files/upload/{threadId}`
  if (allowedExactPaths.has(normalized)) {
    return true;
  }

  // 2. Same-turn PDF raster path dynamically produced by `file_get_page_raster` (for `file_read_image` only)
  if (toolName === "file_read_image" && dynamicRasterPaths.has(normalized)) {
    return true;
  }

  // 3. Relative workspace attachment path ONLY (`workspace/attached_files/<name>` or `attached_files/<name>`).
  // Bare single-segment `<name>` is intentionally disallowed so CWD-relative tools cannot target container files.
  if (!normalized.startsWith("/")) {
    if (segs.length === 2 && segs[0] === "attached_files" && allowedNames.has(segs[1]!)) {
      return true;
    }
    if (segs.length === 3 && segs[0] === "workspace" && segs[1] === "attached_files" && allowedNames.has(segs[2]!)) {
      return true;
    }
    if (
      toolName === "ripgrep" &&
      allowedNames.size > 0 &&
      ((segs.length === 1 && segs[0] === "attached_files") ||
        (segs.length === 2 && segs[0] === "workspace" && segs[1] === "attached_files"))
    ) {
      return true;
    }
    return false;
  }

  // 3b. Task-lane container CWD mount (`/outposts/backend/(workspace/)?attached_files/<name>`):
  // exact absolute equivalent of Rule 3 inside AWS Quick's task_stream sandbox — strictly bound to `allowedNames`.
  const cwdFileMatch = CONTAINER_CWD_ATTACHED_RE.exec(normalized);
  if (cwdFileMatch) {
    return allowedNames.has(cwdFileMatch[1]!);
  }
  if (toolName === "ripgrep" && allowedNames.size > 0 && CONTAINER_CWD_ATTACHED_DIR_RE.test(normalized)) {
    return true;
  }

  // 4. Full AWS Quick container session path — ONLY permitted if session ID strictly matches THIS turn's own threadId
  const containerMatch = CONTAINER_SESSION_ATTACHED_RE.exec(normalized);
  if (containerMatch) {
    const sid = containerMatch[1]!;
    const basename = containerMatch[2]!;
    return ownThreadIds.has(sid) && allowedNames.has(basename);
  }

  // 4b. For `ripgrep` ONLY, permit searching THIS session's own `attached_files` directory when this thread
  // actually carries attachments (strictly bound to `ownThreadIds`, zero cross-tenant exposure).
  if (toolName === "ripgrep" && allowedNames.size > 0) {
    const dirMatch = CONTAINER_SESSION_ATTACHED_DIR_RE.exec(normalized);
    if (dirMatch && ownThreadIds.has(dirMatch[1]!)) {
      return true;
    }
  }

  return false;
}

function parseToolArgsObject(rawArgs: unknown): Record<string, unknown> | null {
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim();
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

function extractStringOrArrayValues(val: unknown, out: string[]): boolean {
  if (typeof val === "string") {
    out.push(val);
    return true;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return false;
    for (const item of val) {
      if (typeof item !== "string") return false;
      out.push(item);
    }
    return true;
  }
  return false;
}

function isAsciiAlnumOrDash(code: number): boolean {
  return (
    code === 45 ||
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

/**
 * Strictly O(n) replacement for `/\bscheduled-[a-z0-9-]+--[a-z0-9-]+\b/gi`.
 * Avoids quadratic backtracking on repeated `"scheduled-scheduled-..."` payloads while keeping
 * cross-session thread-id detection intact (including hyphen-prefixed `foo-scheduled-a--b`).
 */
export function extractScheduledThreadIdsLinear(val: string): string[] {
  if (!val || !val.includes("--")) return [];
  const lower = val.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) | 32));
  if (!lower.includes("scheduled-")) return [];
  const out: string[] = [];
  const len = val.length;
  let i = 0;
  while (i < len) {
    while (i < len && !isAsciiAlnumOrDash(val.charCodeAt(i))) i += 1;
    const tokStart = i;
    while (i < len && isAsciiAlnumOrDash(val.charCodeAt(i))) i += 1;
    let tokEnd = i;
    // Trim trailing hyphens so the match always ends on `[a-z0-9]` (preserving trailing `\b`)
    while (tokEnd > tokStart && val.charCodeAt(tokEnd - 1) === 45) tokEnd -= 1;
    if (tokEnd - tokStart < 14) continue; // min length: `scheduled-a--b` (14)
    const tokLower = lower.slice(tokStart, tokEnd);
    const ddIdx = tokLower.lastIndexOf("--");
    if (ddIdx === -1 || ddIdx + 2 >= tokLower.length) continue;
    let searchPos = 0;
    let schedStart = -1;
    while (searchPos < ddIdx) {
      const idx = tokLower.indexOf("scheduled-", searchPos);
      if (idx === -1 || idx + 10 >= ddIdx) break;
      if (idx === 0 || tokLower.charCodeAt(idx - 1) === 45) {
        schedStart = idx;
        break;
      }
      searchPos = idx + 10;
    }
    if (schedStart === -1) continue;
    out.push(val.slice(tokStart + schedStart, tokEnd));
  }
  return out;
}

function hasSuspiciousCrossSessionReferenceInNonPathArg(
  val: unknown,
  ownThreadIds: ReadonlySet<string>,
  toolName: string,
  depth = 0,
): boolean {
  // Fail-closed on excessive nesting depth so deeply nested payloads cannot bypass scanning.
  if (depth > 4) return true;
  if (val === null || val === undefined) return false;
  if (typeof val === "string") {
    if (
      /(?:^|[\/\\\s"'=])\.\.(?:[\/\\]|$)/.test(val) ||
      /(?:\/(?:outposts\/backend\/)?data\/s3files\/|\/outposts\/|\/etc\/|\/proc\/|\/tmp\/|\/var\/|\/home\/|\/root\/|\/app\/)/i.test(
        val,
      ) ||
      /(?:%2e|%2f|%5c|%00|file:\/\/|~\/)/i.test(val)
    ) {
      return true;
    }
    if (toolName === "ripgrep" && /(?:^|\s)(?:-L|--follow|--no-ignore|--pre(?:=|\s))/i.test(val)) {
      return true;
    }
    const schedMatches = extractScheduledThreadIdsLinear(val);
    if (schedMatches.length > 0) {
      for (const m of schedMatches) {
        if (!ownThreadIds.has(m)) return true;
      }
    }
    return false;
  }
  if (Array.isArray(val)) {
    return val.some((item) => hasSuspiciousCrossSessionReferenceInNonPathArg(item, ownThreadIds, toolName, depth + 1));
  }
  if (typeof val === "object") {
    for (const v of Object.values(val as Record<string, unknown>)) {
      if (hasSuspiciousCrossSessionReferenceInNonPathArg(v, ownThreadIds, toolName, depth + 1)) return true;
    }
  }
  return false;
}

function extractSafeSameSessionRasterPaths(
  payload: Record<string, unknown>,
  ownThreadIds: ReadonlySet<string>,
): string[] {
  const candidates: string[] = [];
  const scanString = (text: string) => {
    const absMatches = text.match(
      /\/(?:outposts\/backend\/)?data\/s3files\/users\/[a-zA-Z0-9_-]+\/sessions\/[a-zA-Z0-9_-]+\/[^\r\n"',)}\]]+\.(?:png|jpe?g|webp)/gi,
    );
    if (absMatches) {
      for (const m of absMatches) {
        const trimmed = m.trim();
        if (containsUnsafePathSyntax(trimmed)) continue;
        const norm = normalizeSafeRelativeOrAbsPath(trimmed);
        const parsed = CONTAINER_SESSION_RASTER_RE.exec(norm);
        if (parsed && ownThreadIds.has(parsed[1]!)) {
          candidates.push(norm);
        }
      }
    }
    // Support task_stream container CWD raster outputs (`/outposts/backend/(workspace|attached_files)/...png`)
    const cwdMatches = text.match(
      /\/outposts\/backend\/(?:workspace|attached_files)\/[^\r\n"'`<>)}\],;]+\.(?:png|jpe?g|webp)/gi,
    );
    if (cwdMatches) {
      for (const m of cwdMatches) {
        const trimmed = m.trim();
        if (!trimmed || containsUnsafePathSyntax(trimmed)) continue;
        const norm = normalizeSafeRelativeOrAbsPath(trimmed);
        const segs = norm.split("/").filter(Boolean);
        if (segs.length >= 4 && !segs.some((s) => s === "." || s === "..")) {
          candidates.push(norm);
        }
      }
    }
    // Support Unicode/CJK and spaces in relative `workspace/` or `attached_files/` raster outputs
    // while strictly rejecting unsafe syntax (`..`, backslashes, glob chars, control chars).
    const relMatches = text.match(
      /(?:^|[\s"'`(,=:])((?:workspace|attached_files)\/[^\r\n"'`<>)}\],;]+\.(?:png|jpe?g|webp))/gi,
    );
    if (relMatches) {
      for (const rawHit of relMatches) {
        const cleaned = rawHit.replace(/^[\s"'`(,=:]+/, "").trim();
        if (!cleaned || containsUnsafePathSyntax(cleaned)) continue;
        const norm = normalizeSafeRelativeOrAbsPath(cleaned);
        const segs = norm.split("/").filter(Boolean);
        if (segs.length >= 2 && !segs.some((s) => s === "." || s === "..")) {
          candidates.push(norm);
        }
      }
    }
  };
  for (const field of [payload.result, payload.output, payload.artifact]) {
    if (typeof field === "string") scanString(field);
    else if (field && typeof field === "object") {
      try {
        scanString(JSON.stringify(field));
      } catch { }
    }
  }
  return candidates;
}

type AuditStatus =
  | "approved_utility"
  | "approved_web"
  | "pending_web_fetch_audit"
  | "approved_web_fetch"
  | "pending_meta_loader_audit"
  | "approved_meta_loader"
  | "pending_audit"
  | "approved_attachment"
  | "pending_salvage"
  | "salvaged"
  | "blocked";

const APPROVED_TERMINAL_STATUSES: ReadonlySet<AuditStatus> = new Set([
  "approved_utility",
  "approved_web",
  "approved_web_fetch",
  "approved_meta_loader",
  "approved_attachment",
  "salvaged",
]);

interface AuditEntry {
  toolName: string;
  status: AuditStatus;
}

export type CloudToolGuardDecision =
  | { action: "allow" }
  | { action: "allow_salvage" }
  | { action: "allow_pending_audit" }
  | {
      action: "block";
      toolName: string;
      reason: string;
      reasonKind: CloudToolBlockReasonKind;
      retryablePlainChat: boolean;
      /** True only when a pre-text client-tool turn can safely run 1-shot `cloud_hijack_retry` (never set on traversal/SSRF/protocol violations). */
      retryableClientToolHijack?: boolean;
    };

export interface CloudToolGuardOptions {
  /** When true, disables cloud sandbox blocking (opt-in ONLY for trusted single-user private servers). Default: false. */
  allowCloudSandboxTools?: boolean;
  /** True when native web search was explicitly enabled on this turn. */
  webSearchEnabled: boolean;
  /** Verified attachment references belonging exclusively to THIS turn / warm thread. */
  attachments: readonly ThreadAttachmentRef[];
  /** Returns all thread/root IDs owned exclusively by THIS turn. */
  getOwnThreadIds: () => readonly string[];
  /**
   * Lowercase registered native outpost model tool names (`device_<16hex>_tool__...`) belonging
   * strictly to THIS session's `NativeOutpostToolRegistry`. Allows `file_read`/`ripgrep` ONLY on
   * AWS Quick's spilled large-result paths under `workspace/tools/<ownModelToolName>/...`.
   */
  nativeToolResultNames?: ReadonlySet<string>;
}

/**
 * Pure per-turn Default-Deny security guard blocking AWS Quick's built-in cloud workspace sandbox
 * tools (`run_python`, `folder_list`, `fdfind`, `file_rag_search`, cross-session `file_read`, etc.)
 * across all lanes (plain chat, coding tools, attachments, and `task_stream` / `quick-opus55`).
 *
 * Only permits:
 *   1. Native client-tool salvage candidates on `direct_chat: true` turns (strictly fenced: blocked on
 *      failed salvage or if unsalvaged at `tool_result`).
 *   2. Public web search (`web_search` / `search_web`), plus `web_fetch` / `fetch_url` ONLY when
 *      `webSearchEnabled` is true AND target URLs pass public `http(s)://` SSRF auditing.
 *   3. Read-only attachment inspection tools (`file_read_image`, `file_read`, `file_read_pdf`, etc.)
 *      STRICTLY when this thread uploaded matching attachments AND `tool_arguments` pass single-file
 *      current-thread path allowlist auditing (fail-closed if arguments are missing, unparseable, or
 *      reference any traversal `..`, bare CWD filenames, or foreign session directories).
 */
/**
 * Returns true if a disallowed path candidate contains explicit traversal, cloud-workspace,
 * system-directory, wildcard, or flag indicators. Such calls must fail closed 403 immediately
 * without granting a client-tool hijack retry.
 */
function classifyBlockedPathShape(raw: string): string {
  const s = raw.trim();
  if (!s) return "empty";
  if (s === "." || s === "./") return "dot_cwd";
  if (s.startsWith("-")) return "flag";
  if (/file:\/\//i.test(s)) return "file_uri";
  if (/[*?[\]]/.test(s)) return "wildcard";
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)|%2e/i.test(s)) return "traversal";
  if (/^[a-zA-Z]:\\/.test(s)) return "win_drive";
  if (s.includes("\\")) return "backslash";
  if (CONTAINER_SESSION_ATTACHED_DIR_RE.test(s)) return "session_attached_dir";
  if (CONTAINER_SESSION_ATTACHED_RE.test(s)) return "session_attached_file";
  if (CONTAINER_CWD_ATTACHED_DIR_RE.test(s)) return "cwd_attached_dir";
  if (CONTAINER_CWD_ATTACHED_RE.test(s)) return "cwd_attached_file";
  if (/^\/(?:outposts\/backend\/)?data\/s3files\//i.test(s)) return "cloud_s3_other";
  if (/^\/(?:workspace\/)?attached_files\/?$/i.test(s)) return "abs_attached_dir";
  if (/^\/(?:workspace\/)?attached_files\/[^/]+$/i.test(s)) return "abs_attached_file";
  if (/^(?:workspace\/)?attached_files\/?$/i.test(s)) return "rel_attached_dir";
  if (/^(?:workspace\/)?attached_files\/[^/]+$/i.test(s)) return "rel_attached_file";
  if (/^\/(?:etc|proc|sys|tmp|var|root|dev|boot)(?:\/|$)/i.test(s)) return "sys_dir";
  if (s.startsWith("/")) return /(?:^|\/)sessions(?:\/|$)/i.test(s) ? "local_abs_sessions" : "local_abs";
  if (!s.includes("/")) return "bare_name";
  return "local_rel";
}

function hasMaliciousOrCloudPathIndicator(candidate: string): boolean {
  const raw = candidate.trim();
  if (!raw || /[\x00-\x1f\x7f]/.test(raw)) return true;
  if (raw.startsWith("-")) return true;
  const isWindowsDrivePath = /^[a-zA-Z]:\\/.test(raw);
  if (raw.includes("\\") && !isWindowsDrivePath) return true;
  const normalized = (isWindowsDrivePath ? raw.replace(/\\+/g, "/") : raw).replace(/\/{2,}/g, "/");
  if (/[*?[\]]/.test(normalized)) return true;
  if (/(?:^|\/)\.\.(?:\/|$)|%2e|%2f|%5c/i.test(normalized)) return true;
  if (/file:\/\//i.test(normalized)) return true;
  if (/(?:^|\/)(?:data\/s3files|outposts\/backend|attached_files|workspace\/tools)(?:\/|$)/i.test(normalized)) return true;
  if (/^\/?sessions(?:\/|$)/i.test(normalized) || /(?:^|\/)sessions\/scheduled-[a-z0-9-]+--[a-z0-9-]+(?:\/|$)/i.test(normalized)) return true;
  if (/^\/(?:etc|proc|sys|tmp|var|root|dev|boot)(?:\/|$)/i.test(normalized)) return true;
  return false;
}

function isOwnNativeToolSpillPath(
  candidate: string,
  toolName: string,
  allowedNames: ReadonlySet<string>,
): boolean {
  if (allowedNames.size === 0) return false;
  if (toolName !== "file_read" && toolName !== "ripgrep") return false;
  if (!candidate || containsUnsafePathSyntax(candidate)) return false;
  const normalized = normalizeSafeRelativeOrAbsPath(candidate);
  if (!normalized) return false;
  const stripped = normalized.replace(/^\/+/, "").replace(/^\.\//, "");
  const parts = stripped.split("/").filter(Boolean);
  if (parts.length < 3 || parts.length > 4) return false;
  if (parts[0]!.toLowerCase() !== "workspace" || parts[1]!.toLowerCase() !== "tools") return false;
  const toolDir = parts[2]!.toLowerCase();
  if (!allowedNames.has(toolDir)) return false;
  if (parts.length === 3) {
    // Allow directory-level search only for `ripgrep`; `file_read` must target a concrete file.
    return toolName === "ripgrep";
  }
  const fileName = parts[3]!;
  if (!fileName || fileName === "." || fileName === ".." || fileName.startsWith("-")) return false;
  return true;
}

export class CloudToolGuard {
  private readonly allowCloudSandboxTools: boolean;
  private readonly webSearchEnabled: boolean;
  private readonly attachments: readonly ThreadAttachmentRef[];
  private readonly hasImageAttachment: boolean;
  private readonly hasFileAttachment: boolean;
  private readonly getOwnThreadIds: () => readonly string[];
  private readonly nativeToolResultNames: ReadonlySet<string>;
  private readonly entries = new Map<string, AuditEntry>();
  private readonly dynamicRasterPaths = new Set<string>();
  private lastKey: string | undefined;

  constructor(options: CloudToolGuardOptions) {
    this.allowCloudSandboxTools = Boolean(options.allowCloudSandboxTools);
    this.webSearchEnabled = Boolean(options.webSearchEnabled);
    this.attachments = options.attachments;
    this.hasImageAttachment = options.attachments.some((a) => a.kind === "image");
    this.hasFileAttachment = options.attachments.some((a) => a.kind === "file");
    this.getOwnThreadIds = options.getOwnThreadIds;
    this.nativeToolResultNames = options.nativeToolResultNames ?? new Set<string>();
  }

  isEnforced(): boolean {
    return !this.allowCloudSandboxTools;
  }

  private isAttachmentToolAllowedForThread(normName: string): boolean {
    if (IMAGE_ATTACHMENT_TOOLS.has(normName)) {
      return this.hasImageAttachment || this.hasFileAttachment;
    }
    if (FILE_ATTACHMENT_TOOLS.has(normName)) {
      if (this.hasFileAttachment) return true;
      if ((normName === "file_read" || normName === "ripgrep") && this.nativeToolResultNames.size > 0) {
        return true;
      }
      return false;
    }
    if (ANY_ATTACHMENT_META_TOOLS.has(normName)) {
      return this.hasImageAttachment || this.hasFileAttachment;
    }
    return false;
  }

  private isHarmlessUtilityTool(normName: string): boolean {
    return HARMLESS_READONLY_UTILITY_TOOLS.has(normName);
  }

  private isPublicWebSearchTool(normName: string): boolean {
    return PUBLIC_WEB_SEARCH_TOOLS.has(normName);
  }

  private isWebFetchToolAllowed(normName: string): boolean {
    return this.webSearchEnabled && WEB_FETCH_TOOLS.has(normName);
  }

  private isMetaLoaderAllowedForThread(normName: string): boolean {
    if (normName === "load_tools") {
      return (
        this.nativeToolResultNames.size > 0 ||
        this.hasFileAttachment ||
        this.hasImageAttachment ||
        this.webSearchEnabled
      );
    }
    if (normName === "load_skill") {
      return this.nativeToolResultNames.size > 0;
    }
    return false;
  }

  private auditMetaLoaderArgs(normName: string, rawArgs: unknown): { ok: true } | { ok: false; reason: string } {
    const argsObj = parseToolArgsObject(rawArgs);
    if (!argsObj) {
      return {
        ok: false,
        reason: `Blocked '${normName}' because its arguments could not be verified. / 无法校验 '${normName}' 的参数，已安全拦截。`,
      };
    }

    if (normName === "load_skill") {
      const requestedSkills: string[] = [];
      for (const [k, v] of Object.entries(argsObj)) {
        if (LOAD_SKILL_ARG_KEYS.has(k.trim().toLowerCase())) {
          if (!extractStringOrArrayValues(v, requestedSkills)) {
            return {
              ok: false,
              reason: "Blocked 'load_skill' due to invalid skill name format. / 'load_skill' 技能名参数格式非法，已安全拦截。",
            };
          }
        }
      }
      if (
        requestedSkills.length === 0 ||
        requestedSkills.some((s) => s.trim().toLowerCase() !== "client_tools")
      ) {
        return {
          ok: false,
          reason: "Blocked 'load_skill' attempting to load a skill outside 'client_tools'. / 检测到 'load_skill' 试图加载非 'client_tools' 技能，已安全拦截。",
        };
      }
      return { ok: true };
    }

    const requestedTools: string[] = [];
    for (const [k, v] of Object.entries(argsObj)) {
      if (LOAD_TOOLS_ARG_KEYS.has(k.trim().toLowerCase())) {
        if (!extractStringOrArrayValues(v, requestedTools)) {
          return {
            ok: false,
            reason: "Blocked 'load_tools' due to invalid tool_names argument format. / 'load_tools' 工具列表参数格式非法，已安全拦截。",
          };
        }
      }
    }
    if (requestedTools.length === 0 || requestedTools.some((t) => !this.isAllowedLoadToolTarget(t))) {
      return {
        ok: false,
        reason: "Blocked 'load_tools' attempting to load tools outside this session's allowed scope. / 检测到 'load_tools' 试图加载非本会话允许范围的工具，已安全拦截。",
      };
    }
    return { ok: true };
  }

  private isAllowedLoadToolTarget(rawTarget: string): boolean {
    const norm = rawTarget.trim().toLowerCase();
    if (!norm || norm === "*" || norm === "all" || /[\s*?[\]\x00-\x1f\x7f]/.test(norm)) {
      return false;
    }
    if (this.nativeToolResultNames.has(norm)) return true;
    if (this.isHarmlessUtilityTool(norm)) return true;
    if (this.isPublicWebSearchTool(norm)) return true;
    if (this.isWebFetchToolAllowed(norm)) return true;
    if (this.isAttachmentToolAllowedForThread(norm)) return true;
    return false;
  }

  /**
   * Resolves the in-flight audit entry strictly bound to `toolName` so a missing/mismatched `tool_id`
   * can NEVER inherit an unrelated `approved_web` or `approved_attachment` entry.
   */
  private resolveEntryKey(toolId: string | undefined, normName?: string): string | undefined {
    const matchesTool = (entry: AuditEntry | undefined): boolean =>
      Boolean(entry && (!normName || entry.toolName === normName));

    if (toolId) {
      const exact = this.entries.get(toolId);
      if (exact) {
        return matchesTool(exact) ? toolId : undefined;
      }
      const def = this.entries.get(DEFAULT_AUDIT_KEY);
      if (matchesTool(def)) return DEFAULT_AUDIT_KEY;
      return undefined;
    }

    if (normName) {
      const matches: Array<[string, AuditEntry]> = [];
      for (const [k, v] of this.entries) {
        if (v.toolName === normName) {
          matches.push([k, v]);
        }
      }
      if (matches.length === 0) return undefined;
      if (matches.length === 1) return matches[0]![0];
      const firstStatus = matches[0]![1].status;
      if (
        APPROVED_TERMINAL_STATUSES.has(firstStatus) &&
        matches.every(([, entry]) => entry.status === firstStatus)
      ) {
        if (this.lastKey && matches.some(([k]) => k === this.lastKey)) {
          return this.lastKey;
        }
        return matches[matches.length - 1]![0];
      }
      return undefined;
    }

    // Without either `toolId` or `toolName`, only resolve unambiguously if exactly 1 entry is active.
    if (this.entries.size === 1) {
      return this.entries.keys().next().value;
    }
    return undefined;
  }

  onIntermediateChunkTool(toolName: string | undefined): CloudToolGuardDecision {
    if (!this.isEnforced()) return { action: "allow" };
    const norm = (toolName || "").trim().toLowerCase() || "unknown";
    return {
      action: "block",
      toolName: norm,
      reason: `Blocked cloud workspace tool '${norm}' during multi-chunk upload for multi-tenant isolation.`,
      reasonKind: "intermediate_chunk",
      retryablePlainChat: false,
    };
  }

  onToolStart(
    toolId: string | undefined,
    toolName: string | undefined,
    opts: { canSalvageNativeTool: boolean; inlineArgs?: unknown },
  ): CloudToolGuardDecision {
    if (!this.isEnforced()) return { action: "allow" };
    const norm = (toolName || "").trim().toLowerCase();
    const key = toolId?.trim() || DEFAULT_AUDIT_KEY;

    // Fail closed if `key` (duplicate `tool_id` or concurrent anonymous `DEFAULT_AUDIT_KEY`) is
    // already registered so a second `tool_start` can never overwrite a `pending_audit` entry.
    const existingEntry = this.entries.get(key);
    if (existingEntry) {
      existingEntry.status = "blocked";
      return {
        action: "block",
        toolName: norm || existingEntry.toolName || "unknown",
        reason: `Blocked duplicate cloud tool start for key '${key}' ('${norm || "unknown"}' vs '${existingEntry.toolName}') for multi-tenant isolation.`,
        reasonKind: "unverified_result",
        retryablePlainChat: false,
      };
    }

    if (opts.canSalvageNativeTool) {
      this.entries.set(key, { toolName: norm || "unknown", status: "pending_salvage" });
      this.lastKey = key;
      return { action: "allow_salvage" };
    }

    if (norm && this.isHarmlessUtilityTool(norm)) {
      this.entries.set(key, { toolName: norm, status: "approved_utility" });
      this.lastKey = key;
      return { action: "allow" };
    }

    if (norm && this.isPublicWebSearchTool(norm)) {
      this.entries.set(key, { toolName: norm, status: "approved_web" });
      this.lastKey = key;
      return { action: "allow" };
    }

    const hasNonEmptyInlineArgs =
      opts.inlineArgs !== undefined &&
      opts.inlineArgs !== null &&
      !(typeof opts.inlineArgs === "object" && !Array.isArray(opts.inlineArgs) && Object.keys(opts.inlineArgs as Record<string, unknown>).length === 0) &&
      !(typeof opts.inlineArgs === "string" && !opts.inlineArgs.trim());

    if (norm && this.isWebFetchToolAllowed(norm)) {
      this.entries.set(key, { toolName: norm, status: "pending_web_fetch_audit" });
      this.lastKey = key;
      if (hasNonEmptyInlineArgs) {
        return this.onToolArguments(toolId, norm, opts.inlineArgs);
      }
      return { action: "allow_pending_audit" };
    }

    if (norm && this.isMetaLoaderAllowedForThread(norm)) {
      this.entries.set(key, { toolName: norm, status: "pending_meta_loader_audit" });
      this.lastKey = key;
      if (hasNonEmptyInlineArgs) {
        return this.onToolArguments(toolId, norm, opts.inlineArgs);
      }
      return { action: "allow_pending_audit" };
    }

    if (norm && this.isAttachmentToolAllowedForThread(norm)) {
      this.entries.set(key, { toolName: norm, status: "pending_audit" });
      this.lastKey = key;
      if (hasNonEmptyInlineArgs) {
        return this.onToolArguments(toolId, norm, opts.inlineArgs);
      }
      return { action: "allow_pending_audit" };
    }

    const displayName = norm || "unknown";
    this.entries.set(key, { toolName: displayName, status: "blocked" });
    this.lastKey = key;
    return {
      action: "block",
      toolName: displayName,
      reason: `Blocked built-in cloud workspace tool '${displayName}' for multi-tenant isolation. / 为保障多租户安全隔离，网关已拦截上游云端沙盒工具 '${displayName}'。`,
      reasonKind: "sandbox_tool",
      retryablePlainChat: true,
      retryableClientToolHijack: true,
    };
  }

  onToolArguments(
    toolId: string | undefined,
    toolName: string | undefined,
    rawArgs: unknown,
    opts?: { salvageAttemptedFailed?: boolean },
  ): CloudToolGuardDecision {
    if (!this.isEnforced()) return { action: "allow" };
    const cleanId = toolId?.trim() || undefined;
    const explicitNorm = (toolName || "").trim().toLowerCase() || undefined;
    const key = this.resolveEntryKey(cleanId, explicitNorm);
    const entry = key ? this.entries.get(key) : undefined;
    const norm = explicitNorm || entry?.toolName || "";

    // Fail closed if `cleanId` already exists in `entries` under a different `toolName`:
    // never let a mismatched `tool_id` fall through to `!entry` branches and overwrite a pending audit.
    if (cleanId && this.entries.has(cleanId) && !entry) {
      const existing = this.entries.get(cleanId)!;
      existing.status = "blocked";
      return {
        action: "block",
        toolName: norm || existing.toolName || "unknown",
        reason: `Blocked mismatched cloud tool arguments for tool_id '${cleanId}' ('${norm || "unknown"}' vs '${existing.toolName}') for multi-tenant isolation.`,
        reasonKind: "unverified_result",
        retryablePlainChat: false,
      };
    }

    // Fail closed if an unnamed `tool_arguments` frame collides with multiple concurrent entries
    // of the same tool name in non-uniform/pending states (never create a synthetic `__default__` entry).
    if (!entry && !cleanId && explicitNorm) {
      let sameNameCount = 0;
      for (const [, v] of this.entries) {
        if (v.toolName === explicitNorm) sameNameCount += 1;
      }
      if (sameNameCount > 1) {
        return {
          action: "block",
          toolName: explicitNorm,
          reason: `Blocked ambiguous unnamed arguments for concurrent cloud tool '${explicitNorm}' for multi-tenant isolation.`,
          reasonKind: "unverified_result",
          retryablePlainChat: false,
        };
      }
    }

    if (entry?.status === "salvaged") {
      return { action: "allow_salvage" };
    }
    if (entry?.status === "pending_salvage") {
      if (opts?.salvageAttemptedFailed) {
        entry.status = "blocked";
        return {
          action: "block",
          toolName: norm || "unknown",
          reason: `Blocked unsalvaged native cloud tool '${norm || "unknown"}' with malformed arguments for multi-tenant isolation.`,
          reasonKind: "sandbox_tool",
          retryablePlainChat: false,
        };
      }
      return { action: "allow_salvage" };
    }
    if (
      entry?.status === "approved_utility" ||
      (!entry && norm && this.isHarmlessUtilityTool(norm)) ||
      entry?.status === "approved_web" ||
      (!entry && norm && this.isPublicWebSearchTool(norm))
    ) {
      return { action: "allow" };
    }

    // Audit `web_fetch` / `fetch_url` arguments strictly: public http(s) URLs only (blocks file://, IMDS, loopback, RFC1918).
    if (
      entry?.status === "pending_web_fetch_audit" ||
      entry?.status === "approved_web_fetch" ||
      (!entry && norm && this.isWebFetchToolAllowed(norm))
    ) {
      const argsObj = parseToolArgsObject(rawArgs);
      if (!argsObj) {
        if (entry) entry.status = "blocked";
        return {
          action: "block",
          toolName: norm || "web_fetch",
          reason: `Blocked '${norm || "web_fetch"}' because its target URL arguments could not be verified.`,
          reasonKind: "path_violation",
          retryablePlainChat: false,
        };
      }
      const urls: string[] = [];
      for (const [k, v] of Object.entries(argsObj)) {
        if (URL_ARG_KEYS.has(k.trim().toLowerCase())) {
          if (!extractStringOrArrayValues(v, urls)) {
            if (entry) entry.status = "blocked";
            return {
              action: "block",
              toolName: norm || "web_fetch",
              reason: `Blocked '${norm || "web_fetch"}' due to invalid URL argument format.`,
              reasonKind: "path_violation",
              retryablePlainChat: false,
            };
          }
        }
      }
      if (urls.length === 0 || urls.some((u) => !isSafePublicFetchUrl(u))) {
        if (entry) entry.status = "blocked";
        return {
          action: "block",
          toolName: norm || "web_fetch",
          reason: `Blocked '${norm || "web_fetch"}' targeting a non-public or disallowed URL.`,
          reasonKind: "path_violation",
          retryablePlainChat: false,
        };
      }
      if (entry) {
        entry.status = "approved_web_fetch";
        if (key === DEFAULT_AUDIT_KEY && cleanId) {
          this.entries.delete(DEFAULT_AUDIT_KEY);
          this.entries.set(cleanId, entry);
          this.lastKey = cleanId;
        }
      } else {
        const newKey = cleanId || DEFAULT_AUDIT_KEY;
        this.entries.set(newKey, { toolName: norm || "web_fetch", status: "approved_web_fetch" });
        this.lastKey = newKey;
      }
      return { action: "allow" };
    }

    // Audit AWS Quick's built-in schema/skill loaders (`load_tools(tool_names: string[])` and
    // `load_skill(name: "client_tools")`) strictly to this session's own scope.
    // Foreign tenant devices (`device_<other>_...`), sandbox tools (`run_python`, `bash`,
    // `list_outposts`), non-`client_tools` skills, corporate connectors, and wildcards fail closed 403.
    if (
      entry?.status === "pending_meta_loader_audit" ||
      entry?.status === "approved_meta_loader" ||
      (!entry && norm && this.isMetaLoaderAllowedForThread(norm))
    ) {
      const loaderName = norm || entry?.toolName || "load_tools";
      const verdict = this.auditMetaLoaderArgs(loaderName, rawArgs);
      if (!verdict.ok) {
        if (entry) entry.status = "blocked";
        return {
          action: "block",
          toolName: loaderName,
          reason: verdict.reason,
          reasonKind: "sandbox_tool",
          retryablePlainChat: false,
          retryableClientToolHijack: false,
        };
      }
      if (entry) {
        entry.status = "approved_meta_loader";
        if (key === DEFAULT_AUDIT_KEY && cleanId) {
          this.entries.delete(DEFAULT_AUDIT_KEY);
          this.entries.set(cleanId, entry);
          this.lastKey = cleanId;
        }
      } else {
        const newKey = cleanId || DEFAULT_AUDIT_KEY;
        this.entries.set(newKey, { toolName: loaderName, status: "approved_meta_loader" });
        this.lastKey = newKey;
      }
      return { action: "allow" };
    }

    if (!norm || !this.isAttachmentToolAllowedForThread(norm)) {
      const displayName = norm || "unknown";
      return {
        action: "block",
        toolName: displayName,
        reason: `Blocked built-in cloud workspace tool '${displayName}' for multi-tenant isolation. / 为保障多租户安全隔离，网关已拦截上游云端沙盒工具 '${displayName}'。`,
        reasonKind: "sandbox_tool",
        retryablePlainChat: !entry,
      };
    }

    const argsObj = parseToolArgsObject(rawArgs);
    if (!argsObj) {
      if (entry) entry.status = "blocked";
      return {
        action: "block",
        toolName: norm,
        reason: `Blocked cloud file tool '${norm}' because its path arguments could not be verified. / 无法校验云端文件工具 '${norm}' 的路径参数，已安全拦截。`,
        reasonKind: "path_violation",
        retryablePlainChat: false,
      };
    }

    const ownThreadIds = new Set(this.getOwnThreadIds().filter(Boolean));
    const pathCandidates: string[] = [];

    for (const [k, v] of Object.entries(argsObj)) {
      const normKey = k.trim().toLowerCase();
      if (PATH_ARG_KEYS.has(normKey)) {
        if (!extractStringOrArrayValues(v, pathCandidates)) {
          if (entry) entry.status = "blocked";
          return {
            action: "block",
            toolName: norm,
            reason: `Blocked cloud file tool '${norm}' due to invalid path argument format. / 云端文件工具 '${norm}' 路径参数格式异常，已安全拦截。`,
            reasonKind: "path_violation",
            retryablePlainChat: false,
          };
        }
      } else if (norm === "ripgrep" && RIPGREP_PATTERN_ARG_KEYS.has(normKey)) {
        // Pure regex/text pattern searched inside the single allowed attachment file (safe to search for `../utils` or `/etc/nginx`).
        continue;
      } else if (norm === "ripgrep" && RIPGREP_FORBIDDEN_BOOL_FLAGS.has(normKey) && Boolean(v)) {
        if (entry) entry.status = "blocked";
        return {
          action: "block",
          toolName: norm,
          reason: `Blocked cloud file tool '${norm}' due to disallowed symlink/ignore flag '${normKey}'.`,
          reasonKind: "path_violation",
          retryablePlainChat: false,
        };
      } else if (hasSuspiciousCrossSessionReferenceInNonPathArg(v, ownThreadIds, norm)) {
        if (entry) entry.status = "blocked";
        return {
          action: "block",
          toolName: norm,
          reason: `Blocked cloud file tool '${norm}' due to disallowed cross-session path reference. / 检测到跨会话或越界路径引用，已安全拦截 '${norm}'。`,
          reasonKind: "path_violation",
          retryablePlainChat: false,
        };
      }
    }

    if (pathCandidates.length === 0) {
      if (entry) entry.status = "blocked";
      return {
        action: "block",
        toolName: norm,
        reason: `Blocked cloud file tool '${norm}' because no explicit current-turn attachment path was specified. / 云端文件工具 '${norm}' 未指定当前会话附件路径，已安全拦截。`,
        reasonKind: "path_violation",
        retryablePlainChat: false,
        retryableClientToolHijack: true,
      };
    }

    for (const candidate of pathCandidates) {
      if (
        !isPathAllowedForThread(candidate, norm, this.attachments, this.dynamicRasterPaths, ownThreadIds) &&
        !isOwnNativeToolSpillPath(candidate, norm, this.nativeToolResultNames)
      ) {
        if (entry) entry.status = "blocked";
        const innocentLocalRepoPath = pathCandidates.every((c) => !hasMaliciousOrCloudPathIndicator(c));
        const retryableInnocentPlainChatFilePath =
          (norm === "file_read" || norm === "ripgrep") &&
          innocentLocalRepoPath &&
          pathCandidates.every((c) => {
            const trimmed = c.trim();
            return trimmed.includes("/") && !trimmed.startsWith("/");
          });
        const pathShape = classifyBlockedPathShape(candidate);
        recordUpstreamAnomaly("cloud_tool_path_blocked", `${norm}:${pathShape}`);
        console.warn(
          JSON.stringify({
            event: "cloud_tool_path_blocked",
            tool: norm,
            pathShape,
            retryable: innocentLocalRepoPath,
          }),
        );
        return {
          action: "block",
          toolName: norm,
          reason: `Blocked cloud file tool '${norm}' attempting to access a path outside this session's attachments. / 检测到越界访问非本会话附件路径，已安全拦截 '${norm}'。`,
          reasonKind: "path_violation",
          retryablePlainChat: retryableInnocentPlainChatFilePath,
          retryableClientToolHijack: innocentLocalRepoPath,
        };
      }
    }

    if (entry) {
      entry.status = "approved_attachment";
      if (key === DEFAULT_AUDIT_KEY && cleanId) {
        this.entries.delete(DEFAULT_AUDIT_KEY);
        this.entries.set(cleanId, entry);
        this.lastKey = cleanId;
      }
    } else {
      const newKey = cleanId || DEFAULT_AUDIT_KEY;
      this.entries.set(newKey, { toolName: norm, status: "approved_attachment" });
      this.lastKey = newKey;
    }
    return { action: "allow" };
  }

  markSalvaged(toolId: string | undefined): void {
    const key = this.resolveEntryKey(toolId?.trim() || undefined);
    if (!key) return;
    const entry = this.entries.get(key);
    if (entry) entry.status = "salvaged";
  }

  onToolResult(
    toolId: string | undefined,
    toolName: string | undefined,
    payload: Record<string, unknown>,
  ): CloudToolGuardDecision {
    if (!this.isEnforced()) return { action: "allow" };
    const cleanId = toolId?.trim() || undefined;
    const explicitNorm = (toolName || "").trim().toLowerCase() || undefined;
    const key = this.resolveEntryKey(cleanId, explicitNorm);
    const entry = key ? this.entries.get(key) : undefined;
    if (cleanId && this.entries.has(cleanId) && !entry) {
      const existing = this.entries.get(cleanId)!;
      this.entries.delete(cleanId);
      if (this.lastKey === cleanId) {
        const remaining = [...this.entries.keys()];
        this.lastKey = remaining.length > 0 ? remaining[remaining.length - 1] : undefined;
      }
      return {
        action: "block",
        toolName: explicitNorm || existing.toolName || "unknown",
        reason: `Blocked mismatched cloud tool result for tool_id '${cleanId}' ('${explicitNorm || "unknown"}' vs '${existing.toolName}') for multi-tenant isolation.`,
        reasonKind: "unverified_result",
        retryablePlainChat: false,
      };
    }
    if (key) {
      this.entries.delete(key);
      if (this.lastKey === key) {
        const remaining = [...this.entries.keys()];
        this.lastKey = remaining.length > 0 ? remaining[remaining.length - 1] : undefined;
      }
    }
    const norm = explicitNorm || entry?.toolName || "unknown";

    if (
      entry?.status === "approved_utility" ||
      entry?.status === "approved_web" ||
      entry?.status === "approved_web_fetch" ||
      entry?.status === "approved_meta_loader" ||
      entry?.status === "salvaged"
    ) {
      return { action: "allow" };
    }
    if (entry?.status === "approved_attachment") {
      if (
        entry.toolName === "file_get_page_raster" ||
        entry.toolName === "file_get_pages_raster" ||
        entry.toolName === "render_slides_for_inspection"
      ) {
        const ownThreadIds = new Set(this.getOwnThreadIds().filter(Boolean));
        for (const rasterPath of extractSafeSameSessionRasterPaths(payload, ownThreadIds)) {
          this.dynamicRasterPaths.add(rasterPath);
        }
      }
      return { action: "allow" };
    }
    if (!entry && (this.isPublicWebSearchTool(norm) || this.isHarmlessUtilityTool(norm))) {
      return { action: "allow" };
    }

    return {
      action: "block",
      toolName: norm,
      reason: `Blocked unverified cloud tool result for '${norm}' for multi-tenant isolation. / 拦截了未通过路径校验的云端工具 '${norm}' 返回结果。`,
      reasonKind: "unverified_result",
      retryablePlainChat: false,
    };
  }
}
