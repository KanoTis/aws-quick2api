import crypto from "node:crypto";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import sharp from "sharp";
import type { QuickFileAttachment } from "../aws-quick/oauth-client.js";
import { redactSecrets } from "../utils/hash.js";
import { isPrivateOrReservedIp } from "../utils/ip-safety.js";
import { sanitizeAttachmentFilename } from "./stream/cloud-tool-guard.js";
import { GatewayError, type NormalizedFile, type NormalizedImage } from "./types.js";

// Bound libvips native memory under high concurrency: disable cross-call op cache,
// cap per-pipeline thread fan-out to 1, and gate concurrent sharp pipelines process-wide.
sharp.cache(false);
sharp.concurrency(1);

export const MAX_CONCURRENT_SHARP_PIPELINES = 6;
let activeSharpPipelines = 0;
const sharpWaitQueue: Array<() => void> = [];

async function withSharpConcurrencySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeSharpPipelines >= MAX_CONCURRENT_SHARP_PIPELINES) {
    await new Promise<void>((resolve) => {
      sharpWaitQueue.push(resolve);
    });
  } else {
    activeSharpPipelines += 1;
  }
  try {
    return await fn();
  } finally {
    const next = sharpWaitQueue.shift();
    if (next) {
      next();
    } else {
      activeSharpPipelines -= 1;
    }
  }
}

export interface QuickImageAttachment {
  type: "image";
  name: string;
  size: number;
  mimeType: string;
  contentSha256: string;
  data: string;
}

export type QuickAttachment = QuickImageAttachment | QuickFileAttachment;

export const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024;
// AWS Quick WebSocket `user_message` enforces a hard 50,000-byte single-frame ceiling.
// Keep total inline image base64 payload <= 40,000 chars (~30 KB raw) so text + JSON envelope always fit safely.
export const MAX_TOTAL_IMAGE_BASE64_CHARS = 40_000;
export const MAX_INLINE_IMAGES = 10;
export const MAX_INLINE_FILES = 5;
export const MAX_IMAGE_DIMENSION = 8_192;
export const MAX_IMAGE_PIXELS = 33_554_432;
export const MAX_INLINE_TEXT_FILE_BYTES = 32_768;
export const MAX_HIGHRES_IMAGE_DIMENSION = 4096;
export const MAX_HIGHRES_RAW_BYTES = 8 * 1024 * 1024;
// AWS Quick `upload-attachment` contentType enum strictly allows ONLY `image/png` and `image/jpeg` for images.
// Other image formats (webp, gif, bmp, avif, etc.) must be transcoded via sharp before out-of-band upload.
export const OAUTH_DIRECT_IMAGE_MIMES = new Set(["image/png", "image/jpeg"]);
export const MAX_REMOTE_IMAGE_REDIRECTS = 3;
export const MAX_WS_RECV_BUF_BYTES = 16 * 1024 * 1024;
// AWS Quick enforces a 65,536-byte (64 KiB) ceiling on the inner `user_message` UTF-8 JSON
// (empirically verified: 64,006 B passes, 66,054 B fails). Budgeting 62,000 B with a 2,400 B
// envelope margin yields 59,600 B of safe single-frame text + custom_prompt capacity (+28% over
// the legacy 46.5 KB budget) while keeping ~5.9 KB headroom below the upstream wire limit.
export const MAX_WS_PAYLOAD_UTF8_BYTES = 62_000;
export const WS_FRAME_ENVELOPE_MARGIN_BYTES = 2_400;
export const MAX_INLINE_CUSTOM_PROMPT_BYTES = 44_000;

export function clampSurrogateEnd(str: string, end: number): number {
  if (end > 0 && end < str.length) {
    const code = str.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) return end - 1;
  }
  return end;
}

export function clampSurrogateStart(str: string, start: number): number {
  if (start > 0 && start < str.length) {
    const code = str.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) return start + 1;
  }
  return start;
}

/**
 * Splits `text` into a UTF-8 byte-bounded `head` (<= `maxBytes`, surrogate-safe) and remaining `tail`.
 */
export function sliceUtf8ByBytes(text: string, maxBytes: number): { head: string; tail: string } {
  const input = text || "";
  if (maxBytes <= 0) return { head: "", tail: input };
  if (!input || Buffer.byteLength(input, "utf8") <= maxBytes) {
    return { head: input, tail: "" };
  }
  let lo = 0;
  let hi = Math.min(input.length, maxBytes);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const safeMid = clampSurrogateEnd(input, mid);
    if (Buffer.byteLength(input.slice(0, safeMid), "utf8") <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  const splitIdx = clampSurrogateEnd(input, lo);
  return { head: input.slice(0, splitIdx), tail: input.slice(splitIdx) };
}

/**
 * Build a compact inline wrapper prompt when an oversized (>59.6KB) conversation/context
 * has been uploaded out-of-band as a `.txt` attachment. Preserves BOTH the opening of the
 * latest user request (for "question first, logs after" inputs) and the trailing context inline
 * so the model immediately sees the user's request regardless of placement.
 */
export function buildOutOfBandContextPrompt(
  fullPrompt: string,
  filename: string,
  maxInlineChars = 3_500,
  isIncremental = false,
  openingHintSource?: string,
  hasClientTools = false,
): string {
  const totalChars = fullPrompt.length;
  const label = isIncremental ? "full incremental context" : "full conversation/context";
  const toolFooter = hasClientTools
    ? "\n\n[Client tool reminder: For actions matching the provided tool schemas (files, directories, shell, or external APIs), emit matching `<tool_call>` JSON blocks.]"
    : "";
  if (maxInlineChars <= 0) {
    if (hasClientTools && !isIncremental) {
      return `[Earlier transcript archive of this session (${totalChars.toLocaleString()} chars; attached for reference only, not a file in the user's local repository). Read or search the attached transcript directly as plain text (without running Python or scripts) if needed to recover earlier turns or the user's request, then answer or emit \`<tool_call>\` blocks for requested actions.]${toolFooter}`;
    }
    if (hasClientTools && isIncremental) {
      return `[The ${label} (${totalChars.toLocaleString()} chars, such as large current-turn tool output) is attached for reference only (not a file on the user's local machine). Read or search the attached context directly as plain text (without running Python or scripts) to inspect the omitted content, then answer or emit \`<tool_call>\` blocks for any next actions.]${toolFooter}`;
    }
    return `[The ${label} (${totalChars.toLocaleString()} chars) is attached as \`${filename}\`. Inspect the attached \`${filename}\` directly in a single targeted search/read without narrating the file read, then respond directly.]`;
  }

  const header =
    hasClientTools && !isIncremental
      ? `[Earlier transcript archive of this session (${totalChars.toLocaleString()} chars; attached for reference only, not a file in the user's local repository). Session start, recent turns, and the latest request are excerpted below. Answer directly from the excerpt if sufficient; if middle turns not shown below are needed, read or search the attached transcript directly as plain text (without running Python or scripts) first, then emit \`<tool_call>\` blocks for requested actions.]`
      : hasClientTools && isIncremental
        ? `[The ${label} (${totalChars.toLocaleString()} chars, including large current-turn input or tool output) is attached for reference only (not a file on the user's local machine), with the opening and tail excerpted below. Answer directly if the excerpt below is sufficient; otherwise read or search the attached context directly as plain text (without running Python or scripts) for the middle portion, and use \`<tool_call>\` blocks for any next tool actions.]`
        : `[The ${label} (${totalChars.toLocaleString()} chars) is attached as \`${filename}\`, with the latest request and recent context excerpted below. Answer directly if the excerpt below already has everything needed; if earlier details, code, or facts are missing or referenced, inspect the attached \`${filename}\` directly in a single targeted search/read without narrating the file read, then respond directly.]`;

  if (totalChars <= maxInlineChars) {
    return [header, "", fullPrompt.trim()].join("\n") + toolFooter;
  }

  const useExplicitHint = Boolean(openingHintSource && openingHintSource.trim());
  // On multi-turn cold replays where `openingHintSource` holds only the latest user turn, reserve
  // a compact slice for Turn 1 (`[Session start]`) so initial project goals/constants stay immediately visible inline.
  const sessionStartBudget =
    useExplicitHint && !isIncremental && maxInlineChars >= 900
      ? Math.min(1_200, Math.floor(maxInlineChars * 0.22))
      : 0;
  const remainingInlineBudget = Math.max(0, maxInlineChars - sessionStartBudget);
  const headBudget = Math.min(1_100, Math.floor(remainingInlineBudget * 0.32));
  const tailBudget = Math.max(0, remainingInlineBudget - headBudget);

  let tailStart = Math.max(0, totalChars - tailBudget);
  if (tailStart > 0) {
    const nextNl = fullPrompt.indexOf("\n", tailStart);
    if (nextNl !== -1 && nextNl < tailStart + 400) {
      tailStart = nextNl + 1;
    }
    tailStart = clampSurrogateStart(fullPrompt, tailStart);
  }
  const tailText = fullPrompt.slice(tailStart).trimStart();

  let sessionStartSnippet = "";
  if (sessionStartBudget > 0 && tailStart > 0) {
    let sEnd = Math.min(sessionStartBudget, tailStart);
    const prevNl = fullPrompt.lastIndexOf("\n", sEnd);
    if (prevNl > Math.floor(sessionStartBudget * 0.45)) sEnd = prevNl;
    sEnd = clampSurrogateEnd(fullPrompt, sEnd);
    const candidateStart = fullPrompt.slice(0, sEnd).trim();
    if (candidateStart && !tailText.includes(candidateStart)) {
      sessionStartSnippet = candidateStart;
    }
  }

  const headSource = useExplicitHint ? openingHintSource! : fullPrompt;
  let headSnippet = "";
  let headMergedContiguously = false;
  if (headSource.length > headBudget) {
    let headEnd = headBudget;
    const prevNl = headSource.lastIndexOf("\n", headEnd);
    if (prevNl > Math.floor(headBudget * 0.5)) {
      headEnd = prevNl;
    } else {
      const nextNl = headSource.indexOf("\n", headEnd);
      if (nextNl !== -1 && nextNl < headEnd + 250) headEnd = nextNl;
    }
    if (!useExplicitHint && headEnd >= tailStart) {
      headEnd = tailStart;
      headMergedContiguously = true;
    }
    headEnd = clampSurrogateEnd(headSource, headEnd);
    headSnippet = headSource.slice(0, headEnd).trim();
  } else {
    headSnippet = headSource.trim();
  }

  // Deduplicate partial overlap when openingHintSource (latest user turn) overlaps the start of tailText
  let includeHead =
    Boolean(headSnippet) &&
    !tailText.includes(headSnippet) &&
    (!sessionStartSnippet || !sessionStartSnippet.includes(headSnippet));
  if (includeHead && useExplicitHint && tailText.length >= 24) {
    const tailProbe = tailText.slice(0, Math.min(80, tailText.length));
    const overlapIdx = headSnippet.indexOf(tailProbe);
    if (overlapIdx === 0) {
      includeHead = false;
    } else if (overlapIdx > 0) {
      headSnippet = headSnippet.slice(0, clampSurrogateEnd(headSnippet, overlapIdx)).trimEnd();
      headMergedContiguously = true;
      includeHead = Boolean(headSnippet);
    }
  }

  const bodyParts: string[] = [];
  if (sessionStartSnippet) {
    bodyParts.push(`[Session start]\n${sessionStartSnippet}`, "...");
  }
  if (includeHead) {
    if (headMergedContiguously) {
      bodyParts.push(`[Opening of latest request]\n${headSnippet}`, tailText);
    } else {
      bodyParts.push(`[Opening of latest request]\n${headSnippet}`, "...", `[Trailing context]\n${tailText}`);
    }
  } else if (sessionStartSnippet) {
    bodyParts.push(`[Trailing context]\n${tailText}`);
  } else {
    bodyParts.push(tailText);
  }

  return [header, "", ...bodyParts].join("\n") + toolFooter;
}

const VALIDATED_IMAGE_LRU_MAX = 512;
const validatedImageLru = new Map<string, { width: number; height: number }>();

/**
 * Fast pixel-header, dimension ceiling & full-stream integrity check so corrupted, truncated, or
 * pixel-bomb (e.g. 16000x16000 30KB PNG -> 4GB RAM) client images fail immediately with `400 invalid_image`
 * (<5ms) instead of causing OOM or reaching AWS Quick S3 and triggering `502` failovers across the pool.
 * Memoizes verified positive image digests in a bounded 512-entry LRU so warm multi-turn sessions carrying
 * up to 100 repeated historical screenshots avoid redundant sharp decodes on every turn.
 */
export async function validateDecodableImageBuffer(
  buf: Buffer,
  mimeHint: string,
): Promise<{ width: number; height: number }> {
  if (buf.byteLength === 0) {
    throw new GatewayError(
      `Empty or invalid image payload (${mimeHint || "image"}); could not decode image data.`,
      400,
      "invalid_image",
    );
  }
  const digestKey = `${buf.byteLength}:${crypto.createHash("sha256").update(buf).digest("base64url")}`;
  const cached = validatedImageLru.get(digestKey);
  if (cached) {
    validatedImageLru.delete(digestKey);
    validatedImageLru.set(digestKey, cached);
    return cached;
  }
  try {
    const dims = await withSharpConcurrencySlot(async () => {
      const meta = await sharp(buf, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
      const width = meta.width || 0;
      const height = meta.height || 0;
      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_IMAGE_DIMENSION ||
        height > MAX_IMAGE_DIMENSION ||
        width * height > MAX_IMAGE_PIXELS
      ) {
        throw new Error("invalid or excessive image dimensions");
      }
      // Full-stream integrity decode across ALL image sizes (no <=128KB exemption):
      // resizing to <=16x16 allocates <=1KB output while forcing libvips to verify full IDAT CRCs / SOS-EOI / WebP stream.
      await sharp(buf, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS })
        .resize(16, 16, { fit: "inside" })
        .raw()
        .toBuffer();
      return { width, height };
    });
    validatedImageLru.set(digestKey, dims);
    if (validatedImageLru.size > VALIDATED_IMAGE_LRU_MAX) {
      const oldestKey = validatedImageLru.keys().next().value;
      if (oldestKey !== undefined) validatedImageLru.delete(oldestKey);
    }
    return dims;
  } catch {
    throw new GatewayError(
      `Invalid, corrupted, or oversized-dimension image payload (${mimeHint || "image"}); could not decode image data.`,
      400,
      "invalid_image",
    );
  }
}

const INLINE_TEXT_EXACT_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/typescript",
  "application/x-typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/sql",
  "application/graphql",
]);

const INLINE_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".log",
  ".json",
  ".xml",
  ".yaml",
  ".yml",
  ".proto",
  ".rb",
  ".swift",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".kts",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".sql",
  ".graphql",
  ".gql",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".sh",
  ".bash",
  ".zsh",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".php",
  ".lua",
  ".r",
  ".scala",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".less",
]);

export function isTextOrCodeFilename(filename: string): boolean {
  const trimmed = filename.trim().toLowerCase();
  if (!trimmed) return false;
  const base = trimmed.split(/[\\/]/).pop() || trimmed;
  if (
    base === "dockerfile" ||
    base.startsWith("dockerfile.") ||
    base === "makefile" ||
    base === "gnumakefile" ||
    base === "cmakelists.txt" ||
    base === ".env" ||
    base.startsWith(".env.")
  ) {
    return true;
  }
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx < 0) return false;
  return INLINE_TEXT_EXTENSIONS.has(base.slice(dotIdx));
}

export function isInlineableTextMimeOrName(mimeType: string, filename: string): boolean {
  const m = mimeType.trim().toLowerCase().split(";")[0]?.trim() || "";
  if (m.startsWith("text/") || INLINE_TEXT_EXACT_MIMES.has(m)) return true;
  if (!m || m === "application/octet-stream") {
    return isTextOrCodeFilename(filename);
  }
  return false;
}

const FATAL_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

export function tryDecodeSmallInlineTextFile(
  filename: string,
  mimeType: string,
  buf: Buffer,
): string | null {
  if (buf.byteLength === 0 || buf.byteLength > MAX_INLINE_TEXT_FILE_BYTES) return null;
  if (!isInlineableTextMimeOrName(mimeType, filename)) return null;
  if (buf.includes(0x00)) return null;
  try {
    const text = FATAL_UTF8_DECODER.decode(buf);
    const safeName = sanitizeAttachmentFilename(filename, "attached_file");
    return `[DOCUMENT filename="${safeName}"]:\n${text}\n[/DOCUMENT]`;
  } catch {
    return null;
  }
}

export function isInlineableNormalizedFile(file: NormalizedFile): boolean {
  if (!file.data || file.url) return false;
  if (!isInlineableTextMimeOrName(file.mimeType, file.filename)) return false;
  const approxDecodedBytes = Math.floor((file.data.length * 3) / 4);
  if (approxDecodedBytes > MAX_INLINE_TEXT_FILE_BYTES + 4) return false;
  const buf = Buffer.from(file.data, "base64");
  return tryDecodeSmallInlineTextFile(file.filename, file.mimeType, buf) !== null;
}

const MAX_VALIDATED_BASE64_LRU = 512;
const validatedBase64ImageLru = new Set<string>();

function isBase64ImageCachedValid(mimeType: string, rawBase64: string): string | null {
  const key = `${mimeType}|${rawBase64.length}|${crypto.createHash("sha256").update(rawBase64).digest("hex")}`;
  if (validatedBase64ImageLru.has(key)) {
    validatedBase64ImageLru.delete(key);
    validatedBase64ImageLru.add(key);
    return null;
  }
  return key;
}

function rememberBase64ImageValid(key: string): void {
  if (validatedBase64ImageLru.size >= MAX_VALIDATED_BASE64_LRU) {
    const oldest = validatedBase64ImageLru.values().next().value;
    if (oldest !== undefined) validatedBase64ImageLru.delete(oldest);
  }
  validatedBase64ImageLru.add(key);
}

/**
 * Pre-lease fast validation (<10ms, zero account selection / WS dial):
 * - Rejects 0-byte / empty base64 images & files immediately with HTTP 400;
 * - Validates full pixel-stream integrity and <=8192x8192 / <=33MP bounds on all inline base64 images.
 */
export async function prevalidateTurnMediaPayloads(
  images: readonly NormalizedImage[] | undefined,
  files?: readonly NormalizedFile[],
): Promise<void> {
  if (images && images.length > 0) {
    await mapWithConcurrency(images, 4, async (img) => {
      if ("data" in img) {
        let mimeType = img.mimeType?.trim() || "image/png";
        let rawBase64 = "";
        const trimmed = (img.data || "").trim();
        const match = /^data:([^;]+);base64,(.*)$/is.exec(trimmed);
        if (match) {
          mimeType = match[1] || mimeType;
          rawBase64 = (match[2] || "").replace(/\s+/g, "");
        } else {
          rawBase64 = trimmed.replace(/\s+/g, "");
        }
        if (!rawBase64) {
          throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
        }
        const missKey = isBase64ImageCachedValid(mimeType, rawBase64);
        if (missKey === null) return;
        const buf = Buffer.from(rawBase64, "base64");
        if (buf.byteLength === 0) {
          throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
        }
        await validateDecodableImageBuffer(buf, mimeType);
        rememberBase64ImageValid(missKey);
      } else if ("url" in img) {
        const url = (img.url || "").trim();
        if (!url) {
          throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
        }
        const dataMatch = /^data:([^;]+);base64,(.*)$/is.exec(url);
        if (dataMatch) {
          const mimeType = dataMatch[1] || "image/png";
          const rawBase64 = (dataMatch[2] || "").replace(/\s+/g, "");
          if (!rawBase64) {
            throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
          }
          const missKey = isBase64ImageCachedValid(mimeType, rawBase64);
          if (missKey === null) return;
          const buf = Buffer.from(rawBase64, "base64");
          if (buf.byteLength === 0) {
            throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_image");
          }
          await validateDecodableImageBuffer(buf, mimeType);
          rememberBase64ImageValid(missKey);
        }
      }
    });
  }
  if (files && files.length > 0) {
    for (const f of files) {
      if (f.data !== undefined) {
        const clean = f.data.replace(/\s+/g, "");
        const buf = clean ? Buffer.from(clean, "base64") : Buffer.alloc(0);
        if (buf.byteLength === 0) {
          throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
        }
        if (buf.byteLength > MAX_REMOTE_IMAGE_BYTES) {
          throw new GatewayError(`Attached file '${f.filename}' exceeds 10 MB limit.`, 400, "payload_too_large");
        }
      } else if (f.url !== undefined) {
        const url = f.url.trim();
        if (!url) {
          throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
        }
      } else {
        throw new GatewayError("Empty or invalid media/file payload.", 400, "invalid_request_error");
      }
    }
  }
}

async function compressImageForQuickFrame(
  buf: Buffer,
  mimeType: string,
  maxBase64Chars: number,
): Promise<{ buf: Buffer; mimeType: string; base64: string }> {
  await validateDecodableImageBuffer(buf, mimeType);
  const maxRawBytes = Math.floor(maxBase64Chars / 4) * 3;
  if (buf.byteLength <= maxRawBytes) {
    const origBase64 = buf.toString("base64");
    if (origBase64.length <= maxBase64Chars) {
      return { buf, mimeType, base64: origBase64 };
    }
  }

  // Binary search the progressive downscale + JPEG ladder (<=3 sharp passes instead of up to 7)
  // to pick the highest-quality step that fits inside the 50KB single-frame budget.
  const steps: Array<[number, number]> = [
    [1280, 72],
    [1024, 64],
    [840, 56],
    [680, 48],
    [540, 40],
    [420, 34],
    [320, 28],
  ];

  const encodeStep = async (idx: number): Promise<Buffer | null> => {
    const [maxDim, quality] = steps[idx]!;
    try {
      return await withSharpConcurrencySlot(() =>
        sharp(buf, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS })
          .rotate()
          .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
          .flatten({ background: { r: 255, g: 255, b: 255 } })
          .jpeg({ quality, mozjpeg: true })
          .toBuffer(),
      );
    } catch {
      return null;
    }
  };

  let lo = 0;
  let hi = steps.length - 1;
  let bestFit: Buffer | null = null;
  let smallest: Buffer | null = null;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = await encodeStep(mid);
    if (!candidate) break;
    if (!smallest || candidate.byteLength < smallest.byteLength) {
      smallest = candidate;
    }
    if (candidate.byteLength <= maxRawBytes) {
      bestFit = candidate;
      hi = mid - 1; // Try higher quality / resolution
    } else {
      lo = mid + 1; // Need smaller size
    }
  }

  if (bestFit) {
    const b64 = bestFit.toString("base64");
    if (b64.length <= maxBase64Chars) {
      return { buf: bestFit, mimeType: "image/jpeg", base64: b64 };
    }
  }

  if (!smallest || smallest.byteLength > maxRawBytes) {
    const lastCandidate = await encodeStep(steps.length - 1);
    if (lastCandidate && (!smallest || lastCandidate.byteLength < smallest.byteLength)) {
      smallest = lastCandidate;
    }
  }

  if (smallest) {
    const b64 = smallest.toString("base64");
    if (b64.length <= maxBase64Chars + 4_000) {
      return { buf: smallest, mimeType: "image/jpeg", base64: b64 };
    }
  }

  throw new GatewayError(
    "Image exceeds AWS Quick 50KB single-frame limit and could not be compressed small enough.",
    400,
    "image_too_large",
  );
}

export function extForImageMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("gif")) return "gif";
  return "png";
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function resolveRawImagePayloads(
  images: readonly NormalizedImage[] | undefined,
  signal?: AbortSignal,
): Promise<Array<{ buf: Buffer; mimeType: string }>> {
  if (!images || images.length === 0) return [];
  if (images.length > MAX_INLINE_IMAGES) {
    throw new GatewayError(
      `Too many images in request (${images.length}; max supported per turn is ${MAX_INLINE_IMAGES}).`,
      400,
      "invalid_request_error",
    );
  }
  const mapped = await mapWithConcurrency(images, 4, async (img) => {
    let mimeType = "image/png";
    let rawBase64 = "";

    if ("data" in img) {
      mimeType = img.mimeType?.trim() || "image/png";
      const match = /^data:([^;]+);base64,(.*)$/s.exec(img.data.trim());
      if (match) {
        mimeType = match[1] || mimeType;
        rawBase64 = match[2] || "";
      } else {
        rawBase64 = img.data.trim();
      }
    } else if ("url" in img && img.url) {
      const url = img.url.trim();
      const dataMatch = /^data:([^;]+);base64,(.*)$/s.exec(url);
      if (dataMatch) {
        mimeType = dataMatch[1] || "image/png";
        rawBase64 = dataMatch[2] || "";
      } else if (/^https?:\/\//i.test(url)) {
        const { contentType, buf } = await fetchSafeRemoteImage(url, signal);
        const ct = contentType.split(";")[0]?.trim().toLowerCase();
        if (!ct || !ct.startsWith("image/")) {
          throw new GatewayError("Remote image URL did not return an image/* Content-Type.", 400, "invalid_image_type");
        }
        if (buf.byteLength === 0) return null;
        return { buf, mimeType: ct };
      } else {
        return null;
      }
    }
    if (!rawBase64) return null;
    const buf = Buffer.from(rawBase64, "base64");
    if (buf.byteLength === 0) return null;
    const cleanMime = mimeType.split(";")[0]?.trim().toLowerCase() || "image/png";
    return { buf, mimeType: cleanMime };
  });
  return mapped.filter((item): item is NonNullable<typeof item> => item !== null);
}

export async function prepareHighResImageForOutOfBand(
  buf: Buffer,
  mimeType: string,
): Promise<{ buf: Buffer; mimeType: string }> {
  const baseMime = mimeType.split(";")[0]?.trim().toLowerCase() || "image/png";
  const normMime = baseMime === "image/jpg" ? "image/jpeg" : baseMime;
  const { width: w, height: h } = await validateDecodableImageBuffer(buf, normMime);
  if (OAUTH_DIRECT_IMAGE_MIMES.has(normMime) && buf.byteLength <= MAX_HIGHRES_RAW_BYTES) {
    if (w <= MAX_HIGHRES_IMAGE_DIMENSION && h <= MAX_HIGHRES_IMAGE_DIMENSION) {
      return { buf, mimeType: normMime };
    }
  }
  try {
    // Standard libjpeg-turbo q=92 is ~8x faster than mozjpeg on 4K WebP/PNG while visually identical;
    // fall back to mozjpeg only if the encoded output still exceeds MAX_HIGHRES_RAW_BYTES (8MB).
    const outBuf = await withSharpConcurrencySlot(async () => {
      let encoded = await sharp(buf, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS })
        .rotate()
        .resize({
          width: MAX_HIGHRES_IMAGE_DIMENSION,
          height: MAX_HIGHRES_IMAGE_DIMENSION,
          fit: "inside",
          withoutEnlargement: true,
        })
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .jpeg({ quality: 92 })
        .toBuffer();
      if (encoded.byteLength > MAX_HIGHRES_RAW_BYTES) {
        encoded = await sharp(buf, { failOn: "error", limitInputPixels: MAX_IMAGE_PIXELS })
          .rotate()
          .resize({
            width: MAX_HIGHRES_IMAGE_DIMENSION,
            height: MAX_HIGHRES_IMAGE_DIMENSION,
            fit: "inside",
            withoutEnlargement: true,
          })
          .flatten({ background: { r: 255, g: 255, b: 255 } })
          .jpeg({ quality: 88, mozjpeg: true })
          .toBuffer();
      }
      return encoded;
    });
    return { buf: outBuf, mimeType: "image/jpeg" };
  } catch {
    throw new GatewayError(
      `Unsupported or corrupted image format (${normMime}); could not convert to JPEG/PNG for AWS Quick upload.`,
      400,
      "invalid_image",
    );
  }
}

export async function resolveNormalizedFiles(
  files: readonly NormalizedFile[] | undefined,
  signal?: AbortSignal,
): Promise<Array<{ filename: string; mimeType: string; buf: Buffer }>> {
  if (!files || files.length === 0) return [];
  if (files.length > MAX_INLINE_FILES) {
    throw new GatewayError(
      `Too many files in request (${files.length}; max supported per turn is ${MAX_INLINE_FILES}).`,
      400,
      "invalid_request_error",
    );
  }
  const mapped = await mapWithConcurrency(files, 4, async (f) => {
    let buf: Buffer;
    let mimeType = f.mimeType.trim().toLowerCase() || "application/octet-stream";
    if (f.data) {
      buf = Buffer.from(f.data, "base64");
    } else if (f.url) {
      const fetched = await fetchSafeRemoteImage(f.url, signal);
      buf = fetched.buf;
      const remoteCt = fetched.contentType.split(";")[0]?.trim().toLowerCase();
      if (remoteCt && remoteCt !== "application/octet-stream") {
        mimeType = remoteCt;
      }
    } else {
      return null;
    }
    if (buf.byteLength === 0) return null;
    if (buf.byteLength > MAX_REMOTE_IMAGE_BYTES) {
      throw new GatewayError(`Attached file '${f.filename}' exceeds 10 MB limit.`, 400, "payload_too_large");
    }
    return { filename: sanitizeAttachmentFilename(f.filename, "attached_file"), mimeType, buf };
  });
  return mapped.filter((item): item is { filename: string; mimeType: string; buf: Buffer } => item !== null);
}

export async function compressResolvedImagesForQuickFrame(
  resolved: ReadonlyArray<{ buf: Buffer; mimeType: string }>,
  totalBase64Budget = MAX_TOTAL_IMAGE_BASE64_CHARS,
): Promise<QuickImageAttachment[]> {
  if (resolved.length === 0) return [];
  const effectiveTotalBudget = Math.max(12_000, Math.min(MAX_TOTAL_IMAGE_BASE64_CHARS, totalBase64Budget));
  // Scale per-image budget strictly by image count (floor 2.4KB) so 6-10 images never exceed 50KB total.
  const perImageBudget = Math.max(2_400, Math.floor(effectiveTotalBudget / resolved.length));

  return mapWithConcurrency(resolved, 4, async ({ buf, mimeType }, idx) => {
    const fitted = await compressImageForQuickFrame(buf, mimeType, perImageBudget);
    const contentSha256 = crypto.createHash("sha256").update(fitted.buf).digest("hex");
    const ext = extForImageMime(fitted.mimeType);
    return {
      type: "image" as const,
      name: `user_image_${String(idx + 1).padStart(3, "0")}.${ext}`,
      size: fitted.buf.byteLength,
      mimeType: fitted.mimeType,
      contentSha256,
      data: `data:${fitted.mimeType};base64,${fitted.base64}`,
    };
  });
}

/**
 * Convert OpenAI/Anthropic NormalizedImage entries into AWS Quick `user_message.payload.attachments`.
 * Supports inline base64, `data:image/...;base64,...` URIs, and remote `http(s)://` image URLs.
 */
export async function buildQuickImageAttachments(
  images: readonly NormalizedImage[] | undefined,
  signal?: AbortSignal,
  totalBase64Budget = MAX_TOTAL_IMAGE_BASE64_CHARS,
): Promise<QuickImageAttachment[]> {
  const resolved = await resolveRawImagePayloads(images, signal);
  return compressResolvedImagesForQuickFrame(resolved, totalBase64Budget);
}

export function mapAttachmentUploadError(
  err: unknown,
  contextLabel: string,
  clientSignal?: AbortSignal,
): GatewayError {
  if (err instanceof GatewayError) return err;
  if (clientSignal?.aborted) {
    return new GatewayError("Request aborted by client.", 499, "client_aborted");
  }
  if (err instanceof Error) {
    const errCause = (err as { cause?: unknown }).cause;
    const isCauseTimeout =
      errCause instanceof Error &&
      (errCause.name === "TimeoutError" || /aborted due to timeout|timed out/i.test(errCause.message));
    const isTimeoutAbort =
      err.name === "TimeoutError" ||
      /aborted due to timeout|timed out/i.test(err.message) ||
      isCauseTimeout;
    if (isTimeoutAbort) {
      const timeoutMsg = isCauseTimeout && errCause instanceof Error ? errCause.message : err.message;
      return new GatewayError(`${contextLabel}: ${redactSecrets(timeoutMsg || "timed out")}`, 504, "timeout_error");
    }
    if (err.name === "AbortError" || /this operation was aborted|the operation was aborted/i.test(err.message)) {
      return new GatewayError("Request aborted by client.", 499, "client_aborted");
    }
  }
  const raw = err instanceof Error ? err.message : String(err || "unknown");
  const reason = redactSecrets(raw);
  if (/blocked by aws quick dlp policy/i.test(reason)) {
    return new GatewayError(reason, 400, "content_filtered");
  }
  const statusMatch = /\((?:inner\s+)?(\d{3})\)/i.exec(reason);
  const upstreamStatus = statusMatch ? Number(statusMatch[1]) : 0;
  const isOidcRefresh = /oidc refresh_token failed/i.test(reason);
  if (upstreamStatus === 429) {
    return new GatewayError(`${contextLabel}: ${reason}`, 429, "rate_limit_exceeded");
  }
  if (!isOidcRefresh && (upstreamStatus === 401 || upstreamStatus === 403)) {
    const gwErr = new GatewayError(`${contextLabel}: ${reason}`, upstreamStatus, "upstream_auth_error");
    if ((err as { oauthAlreadyRefreshed?: boolean })?.oauthAlreadyRefreshed) {
      (gwErr as GatewayError & { oauthAlreadyRefreshed?: boolean }).oauthAlreadyRefreshed = true;
    }
    return gwErr;
  }
  if (!isOidcRefresh && upstreamStatus >= 400 && upstreamStatus < 500) {
    return new GatewayError(`${contextLabel}: ${reason}`, upstreamStatus, "invalid_request_error");
  }
  return new GatewayError(`${contextLabel}: ${reason}`, 502, "upstream_error");
}

export function appendWsRecvBuf(
  recvBuf: Buffer<ArrayBuffer>,
  data: Buffer | ArrayBuffer | Buffer[],
): Buffer<ArrayBuffer> {
  const chunk = (Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data)) as Buffer<ArrayBuffer>;
  if (recvBuf.length + chunk.length > MAX_WS_RECV_BUF_BYTES) {
    throw new GatewayError("Upstream WebSocket frame buffer exceeded 16 MB limit.", 502, "upstream_frame_too_large");
  }
  return recvBuf.length === 0 ? chunk : (Buffer.concat([recvBuf, chunk]) as Buffer<ArrayBuffer>);
}

export { isPrivateOrReservedIp };

export async function assertSafeRemoteImageUrl(
  rawUrl: string,
  signal?: AbortSignal,
  dnsTimeoutMs = 5_000,
): Promise<{
  parsed: URL;
  pinnedIp: string;
  family: 4 | 6;
}> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new GatewayError("Invalid image URL.", 400, "invalid_image_url");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new GatewayError("Image URL must use http or https.", 400, "invalid_image_url");
  }
  if (parsed.username || parsed.password) {
    throw new GatewayError("Image URL must not embed credentials.", 400, "invalid_image_url");
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (
    !bareHost ||
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal")
  ) {
    throw new GatewayError("Blocked private/internal image URL host.", 400, "ssrf_blocked");
  }
  const ipVer = net.isIP(bareHost);
  if (ipVer === 4 || ipVer === 6) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new GatewayError("Blocked private/internal image URL IP.", 400, "ssrf_blocked");
    }
    return { parsed, pinnedIp: bareHost, family: ipVer };
  }
  if (signal?.aborted) {
    throw new GatewayError("Image URL resolution aborted.", 499, "client_aborted");
  }
  let addrs: { address: string; family: number }[];
  try {
    addrs = await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new GatewayError("Image URL resolution aborted.", 499, "client_aborted"));
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("DNS lookup timed out"));
      }, dnsTimeoutMs);
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      dns.lookup(bareHost, { all: true, verbatim: true }).then(
        (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  } catch (err) {
    if (err instanceof GatewayError) throw err;
    throw new GatewayError("Failed to resolve image URL hostname.", 400, "invalid_image_url");
  }
  if (!addrs.length || addrs.some((a) => isPrivateOrReservedIp(a.address))) {
    throw new GatewayError("Blocked image URL resolving to private/internal IP.", 400, "ssrf_blocked");
  }
  const first = addrs[0]!;
  return {
    parsed,
    pinnedIp: first.address,
    family: first.family === 6 ? 6 : 4,
  };
}

export function pinnedHttpGet(
  parsed: URL,
  pinnedIp: string,
  family: 4 | 6,
  signal?: AbortSignal,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; buf: Buffer }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GatewayError("Remote image request aborted.", 499, "request_aborted"));
      return;
    }
    const isHttps = parsed.protocol === "https:";
    const mod = isHttps ? https : http;
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const bareHostname = parsed.hostname.replace(/^\[|\]$/g, "");
    const req = mod.request(
      {
        hostname: bareHostname,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        headers: {
          Host: parsed.host,
          "User-Agent": "aws-quick2api/image-fetch",
        },
        ...(isHttps && !net.isIP(bareHostname) ? { servername: bareHostname } : {}),
        // Pin DNS resolution directly to the validated IP to eliminate DNS Rebinding (TOCTOU).
        // Node >=20 enables `autoSelectFamily` by default and passes `{ all: true }` to custom lookup.
        lookup: (_hostname, opts, cb) => {
          if (opts && typeof opts === "object" && opts.all) {
            (cb as unknown as (err: NodeJS.ErrnoException | null, addrs: Array<{ address: string; family: number }>) => void)(
              null,
              [{ address: pinnedIp, family }],
            );
          } else {
            cb(null, pinnedIp, family);
          }
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.resume();
          done(() => resolve({ status, headers: res.headers, buf: Buffer.alloc(0) }));
          return;
        }
        const declaredLen = Number(res.headers["content-length"] || "0");
        if (Number.isFinite(declaredLen) && declaredLen > MAX_REMOTE_IMAGE_BYTES) {
          res.destroy();
          req.destroy();
          done(() => reject(new GatewayError("Remote image exceeds 10 MB limit.", 400, "image_too_large")));
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on("data", (chunk: Buffer) => {
          const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += b.byteLength;
          if (totalBytes > MAX_REMOTE_IMAGE_BYTES) {
            res.destroy();
            req.destroy();
            done(() => reject(new GatewayError("Remote image exceeds 10 MB limit.", 400, "image_too_large")));
            return;
          }
          chunks.push(b);
        });
        res.on("end", () => {
          done(() => resolve({ status, headers: res.headers, buf: Buffer.concat(chunks) }));
        });
        res.on("error", (err) => done(() => reject(err)));
      },
    );
    const onAbort = () => {
      req.destroy();
      done(() => reject(new GatewayError("Remote image request aborted.", 499, "request_aborted")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      req.destroy();
      done(() => reject(new GatewayError("Timed out fetching remote image URL.", 400, "invalid_image_url")));
    }, 15_000);
    timer.unref?.();
    req.on("error", (err) => done(() => reject(err)));
    req.end();
  });
}

async function fetchSafeRemoteImage(
  initialUrl: string,
  signal?: AbortSignal,
): Promise<{ contentType: string; buf: Buffer }> {
  let current = initialUrl;
  for (let hop = 0; hop <= MAX_REMOTE_IMAGE_REDIRECTS; hop++) {
    const { parsed, pinnedIp, family } = await assertSafeRemoteImageUrl(current, signal);
    const res = await pinnedHttpGet(parsed, pinnedIp, family, signal);
    if (res.status >= 300 && res.status < 400) {
      const loc = typeof res.headers.location === "string" ? res.headers.location : undefined;
      if (!loc || hop === MAX_REMOTE_IMAGE_REDIRECTS) {
        throw new GatewayError("Too many or invalid redirects for image URL.", 400, "invalid_image_url");
      }
      current = new URL(loc, parsed).toString();
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      throw new GatewayError(`Failed to fetch image URL (${res.status}).`, 400, "invalid_image_url");
    }
    const ct = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : "";
    return { contentType: ct, buf: res.buf };
  }
  throw new GatewayError("Too many redirects for image URL.", 400, "invalid_image_url");
}

/**
 * Fast bilingual token estimator (~3.8 chars/token for ASCII, ~1.5 chars/token for CJK/non-ASCII).
 */
export function estimatePromptTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 3.8 + nonAscii / 1.5);
}

export function jsonStringUtf8Bytes(s: string): number {
  if (!s) return 0;
  return Buffer.byteLength(JSON.stringify(s), "utf8");
}

/**
 * Splits a UTF-8 string into chunks that strictly fit AWS Quick's 62KB single-frame budget
 * (59.6KB payload + 2.4KB JSON/CBOR envelope margin, safely below the 64 KiB wire ceiling),
 * preferring newline boundaries and never splitting UTF-16 surrogate pairs.
 */
export function splitPromptIntoSafeChunks(
  prompt: string,
  customPrompt: string | null,
  maxFrameBytes = MAX_WS_PAYLOAD_UTF8_BYTES,
): { chunks: string[]; effectiveCustomPrompt: string | null } {
  const customBytes = customPrompt ? jsonStringUtf8Bytes(customPrompt) : 0;
  const promptBytes = jsonStringUtf8Bytes(prompt);
  const safeFinalTotal = Math.max(4_096, maxFrameBytes - WS_FRAME_ENVELOPE_MARGIN_BYTES);

  if (promptBytes + customBytes <= safeFinalTotal) {
    return { chunks: [prompt], effectiveCustomPrompt: customPrompt };
  }

  let effectiveCustomPrompt = customPrompt;
  let fullText = prompt;
  if (customPrompt && customBytes > Math.min(MAX_INLINE_CUSTOM_PROMPT_BYTES, Math.max(4_096, safeFinalTotal - 4_096))) {
    // Keep the tail (including any tool-bridge instructions) inside native `custom_prompt`
    // so AWS Quick does not treat system/tool instructions as untrusted user-message prompt injection.
    const keepBudget = Math.min(MAX_INLINE_CUSTOM_PROMPT_BYTES, Math.max(4_096, safeFinalTotal - 6_144));
    let keepStart = customPrompt.length;
    let keptBytes = 0;
    while (keepStart > 0) {
      const prevIdx = keepStart - 1;
      const chBytes = jsonStringUtf8Bytes(customPrompt[prevIdx]!) - 2; // exclude surrounding JSON quotes
      if (keptBytes + chBytes > keepBudget) break;
      keptBytes += chBytes;
      keepStart = prevIdx;
    }
    // Avoid splitting UTF-16 surrogate pairs and snap to a nearby newline boundary,
    // NEVER slicing into trailing structured JSON / tool-schema sections (spilling half-sliced tool
    // schemas into `user_message.text` trips untrusted prompt-injection heuristics).
    const markerCandidates = [
      customPrompt.lastIndexOf("\nOutput format preference:"),
      customPrompt.lastIndexOf("\n## Structured JSON Output Requirement"),
      customPrompt.lastIndexOf("\n## Structured JSON Schema Output Requirement"),
      customPrompt.lastIndexOf("\n## Client Tools (JSON Schema)"),
      customPrompt.lastIndexOf("\n## Tool Schemas (JSON)"),
    ].filter((idx) => idx >= 0);
    const earliestProtectedMarker = markerCandidates.length > 0 ? Math.min(...markerCandidates) : -1;
    const toolSectionStart = earliestProtectedMarker >= 0 ? earliestProtectedMarker + 1 : -1;
    if (
      toolSectionStart >= 0 &&
      keepStart > toolSectionStart &&
      jsonStringUtf8Bytes(customPrompt.slice(toolSectionStart)) <=
        Math.max(4_096, MAX_WS_PAYLOAD_UTF8_BYTES - WS_FRAME_ENVELOPE_MARGIN_BYTES - 1_536)
    ) {
      keepStart = toolSectionStart;
    }
    if (keepStart > 0 && keepStart < customPrompt.length && keepStart !== toolSectionStart) {
      const code = customPrompt.charCodeAt(keepStart);
      if (code >= 0xdc00 && code <= 0xdfff) keepStart += 1;
      const nl = customPrompt.indexOf("\n", keepStart);
      if (
        nl !== -1 &&
        nl - keepStart < 512 &&
        (toolSectionStart === -1 || keepStart > toolSectionStart || nl + 1 <= toolSectionStart)
      ) {
        keepStart = nl + 1;
      }
    }
    let overflowHead = customPrompt.slice(0, keepStart).trim();
    // Ironclad safety invariant: NEVER decapitate `Output format preference:` / `Schemas:` mid-JSON
    // across either `overflowHead` or `keptTail` when inline images compress `safeFinalTotal`.
    let keptTail = customPrompt.slice(keepStart).trim();
    if (toolSectionStart >= 0 && keepStart > toolSectionStart) {
      overflowHead = customPrompt.slice(0, Math.max(0, toolSectionStart - 1)).trim();
      keptTail = customPrompt.slice(toolSectionStart).trim();
    }
    effectiveCustomPrompt = keptTail || null;
    if (overflowHead) {
      fullText = `[Reference Context]\n${overflowHead}\n\n${prompt}`;
    }
  }

  const reserved = effectiveCustomPrompt ? jsonStringUtf8Bytes(effectiveCustomPrompt) : 0;
  const intermediateLimit = Math.max(8_192, MAX_WS_PAYLOAD_UTF8_BYTES - WS_FRAME_ENVELOPE_MARGIN_BYTES);
  const rawFinalRoom = safeFinalTotal - reserved;
  const finalLimit = Math.max(1_024, Math.min(intermediateLimit, rawFinalRoom));

  const chunks: string[] = [];
  let offset = 0;
  const len = fullText.length;

  while (offset < len) {
    const remainingSlice = fullText.slice(offset);
    const remainingBytes = jsonStringUtf8Bytes(remainingSlice);
    if (remainingBytes <= finalLimit) {
      chunks.push(remainingSlice);
      break;
    }

    const targetBytes =
      remainingBytes <= intermediateLimit
        ? Math.max(1_024, remainingBytes - Math.floor(finalLimit * 0.8))
        : intermediateLimit;

    let lo = offset + 1;
    let hi = Math.min(len, offset + targetBytes);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (jsonStringUtf8Bytes(fullText.slice(offset, mid)) <= targetBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    let end = lo;

    if (end > offset && end < len) {
      const code = fullText.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }

    // Prefer clean conversation turn boundaries (`[USER]:`, `[ASSISTANT]:`, `[TOOL_RESULT`, or `\n\n`)
    // before falling back to an arbitrary newline so historical `<tool_call>` blocks stay intact.
    const minTurnBreak = offset + Math.floor((end - offset) * 0.55);
    const searchSliceEnd = end;
    let chosenTurnBreak = -1;
    for (const marker of ["\n\n[USER]:", "\n\n[ASSISTANT]:", "\n\n[TOOL_RESULT", "\n\n"]) {
      const idx = fullText.lastIndexOf(marker, searchSliceEnd - 1);
      if (idx >= minTurnBreak && idx + 2 < end) {
        chosenTurnBreak = Math.max(chosenTurnBreak, idx + 2);
      }
    }
    if (chosenTurnBreak > offset) {
      end = chosenTurnBreak;
    } else {
      const minBreak = offset + Math.floor((end - offset) * 0.8);
      const nl = fullText.lastIndexOf("\n", end - 1);
      if (nl >= minBreak) {
        end = nl + 1;
      }
    }

    if (end <= offset) end = Math.min(len, offset + 1);
    chunks.push(fullText.slice(offset, end));
    offset = end;
  }

  return { chunks, effectiveCustomPrompt };
}
