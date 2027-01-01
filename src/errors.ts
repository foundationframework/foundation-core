/**
 * Reading a Foundation error — SoT §10.5, §10.6, §12.3.
 *
 * `FOUNDATION_ERROR_CODES` lists thirty-one codes and the contract states plainly that "the
 * frontend switches on these; it never parses `message`". Nine files across the packages
 * were nonetheless reaching into `error.body.error.safe_message` by hand, each with its own
 * fallback and its own idea of which shapes to expect. That is how a customer ends up seeing
 * "[object Object]" in one surface and a stack trace in another.
 *
 * So this reads an error once, structurally, and answers the three questions a surface
 * actually has:
 *
 *   What may I show the customer? · Is this worth retrying? · Is this a *session* problem?
 *
 * The third matters most. §12.3 requires session errors to drive the session state machine
 * rather than a toast — a revoked session rendered as "something went wrong, try again"
 * leaves the user clicking retry against a door that will not open until they sign in again.
 *
 * Nothing here formats an internal detail. `safe_message` is pre-translated and
 * customer-safe by contract; everything else in the envelope stays for logs.
 *
 * Ported from Foundation v1 (packages/foundation/core/src/errors.ts) unchanged -- a real gap,
 * no v2 equivalent found anywhere. `FOUNDATION_ERROR_CODES`/`RETRYABLE_ERROR_CODES`/
 * `SESSION_ERROR_CODES`/`FoundationErrorCode`/`FoundationFieldError` didn't exist in v2's
 * contracts either -- added as a new `foundation-contracts/errors.ts` module alongside this.
 */
import type { FoundationErrorCode, FoundationFieldError } from "@ottili/foundation-contracts/errors";
import {
  RETRYABLE_ERROR_CODES,
  SESSION_ERROR_CODES,
} from "@ottili/foundation-contracts/errors";

export interface NormalisedError {
  /**
   * True when a Foundation envelope was found.
   *
   * Separate from the code because they answer different questions. A server response
   * missing its `code` still carries a `safe_message` that is customer-safe by contract, and
   * throwing that away to show "something went wrong" discards the one useful thing it had.
   */
  recognised: boolean;
  code: FoundationErrorCode | "FOUNDATION_UNEXPECTED";
  /** Customer-safe, pre-translated. Never an internal message. */
  safeMessage: string;
  /** Quoted to support. Empty when the failure never reached the server. */
  supportId: string;
  retryable: boolean;
  fieldErrors: readonly FoundationFieldError[];
  /** True when the request never reached a Foundation service at all. */
  transport: boolean;
}

const GENERIC_SAFE_MESSAGE = "Something went wrong. Please try again.";
const OFFLINE_SAFE_MESSAGE = "Ottili could not be reached. Check your connection and try again.";

/**
 * Reads any error into the shape a surface can render.
 *
 * Structural rather than `instanceof`, deliberately: the same error crosses a package
 * boundary as a thrown class, as a parsed response body, and as a plain object rehydrated
 * from a worker — and a check that only recognised one of those would silently fall through
 * to the generic message for the other two.
 */
export function readFoundationError(error: unknown): NormalisedError {
  const body = findErrorBody(error);

  if (body) {
    const code = (typeof body.code === "string" ? body.code : "FOUNDATION_UNEXPECTED") as
      | FoundationErrorCode
      | "FOUNDATION_UNEXPECTED";

    return {
      recognised: true,
      code,
      safeMessage:
        typeof body.safe_message === "string" && body.safe_message.trim().length > 0
          ? body.safe_message
          : GENERIC_SAFE_MESSAGE,
      supportId: typeof body.support_id === "string" ? body.support_id : "",
      retryable:
        body.retryable === true || (RETRYABLE_ERROR_CODES as readonly string[]).includes(code),
      fieldErrors: Array.isArray(body.field_errors) ? (body.field_errors as FoundationFieldError[]) : [],
      transport: false,
    };
  }

  // Already-normalised runtime error (the `MappedError` the Foundation provider hands to its
  // boundary). It carries the customer-safe message and code in camelCase, so it must be
  // readable here too — otherwise the boundary re-reads a generic message and loses the
  // specific title/safe text the contract promised (SoT §10.5).
  const mapped = asMappedError(error);
  if (mapped) {
    const code = (typeof mapped.code === "string" ? mapped.code : "FOUNDATION_UNEXPECTED") as
      | FoundationErrorCode
      | "FOUNDATION_UNEXPECTED";
    return {
      recognised: true,
      code,
      safeMessage: mapped.safeMessage,
      supportId: typeof mapped.supportId === "string" ? mapped.supportId : "",
      retryable: (RETRYABLE_ERROR_CODES as readonly string[]).includes(code),
      fieldErrors: [],
      transport: false,
    };
  }

  // A network failure never reached a service, so there is no support id to quote and
  // nothing internal to leak — but it *is* worth retrying, which a generic error is not.
  if (isNetworkFailure(error)) {
    return {
      recognised: true,
      code: "FOUNDATION_SERVICE_UNAVAILABLE",
      safeMessage: OFFLINE_SAFE_MESSAGE,
      supportId: "",
      retryable: true,
      fieldErrors: [],
      transport: true,
    };
  }

  return {
    recognised: false,
    code: "FOUNDATION_UNEXPECTED",
    // Never `error.message`: an unrecognised throw is exactly the case where the message is
    // an internal one, and §10.5 keeps those server-side.
    safeMessage: GENERIC_SAFE_MESSAGE,
    supportId: "",
    retryable: false,
    fieldErrors: [],
    transport: false,
  };
}

interface RawErrorBody {
  code?: unknown;
  safe_message?: unknown;
  support_id?: unknown;
  retryable?: unknown;
  field_errors?: unknown;
}

/** Finds the error body wherever it is nested, without assuming one wrapping. */
function findErrorBody(error: unknown): RawErrorBody | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as Record<string, unknown>;

  // Thrown FoundationApiError, or anything else carrying the envelope.
  const fromBody = (candidate["body"] as { error?: unknown } | undefined)?.error;
  if (isErrorBody(fromBody)) return fromBody;

  // A parsed response body: { error, meta }.
  if (isErrorBody(candidate["error"])) return candidate["error"] as RawErrorBody;

  // FastAPI wraps a raised HTTPException detail.
  const detail = candidate["detail"] as { error?: unknown } | undefined;
  if (isErrorBody(detail?.error)) return detail!.error as RawErrorBody;

  // The body itself.
  if (isErrorBody(candidate)) return candidate as RawErrorBody;

  return null;
}

function isErrorBody(value: unknown): value is RawErrorBody {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  /*
   * Keyed on `safe_message` rather than on `code`.
   *
   * A `code` alone identifies nothing — plenty of objects carry one, and `{ code:
   * "ECONNRESET" }` is not a Foundation error. `safe_message` is distinctive, mandated by
   * the contract, and customer-safe by definition, so an otherwise-malformed envelope that
   * still has one is worth reading rather than discarding.
   */
  return typeof candidate["safe_message"] === "string";
}

/**
 * Recognises an already-normalised runtime error (`MappedError`): `{ safeMessage, supportId?,
 * code? }`). The Foundation provider maps a thrown error into this shape and passes it to its
 * boundary, which re-reads it through `describeError`. Keyed on a non-empty `safeMessage` so
 * it never collides with the snake_case envelope handled above.
 */
function asMappedError(
  error: unknown,
): { code?: string | undefined; safeMessage: string; supportId?: string | undefined } | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as Record<string, unknown>;
  if (typeof candidate["safeMessage"] !== "string" || candidate["safeMessage"].trim().length === 0) {
    return null;
  }
  return {
    code: typeof candidate["code"] === "string" ? candidate["code"] : undefined,
    safeMessage: candidate["safeMessage"],
    supportId: typeof candidate["supportId"] === "string" ? candidate["supportId"] : undefined,
  };
}

function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!(error instanceof Error)) return false;
  return error.name === "NetworkError" || /fetch|network/i.test(error.message);
}

/** The single extraction the packages were each reimplementing. */
export function safeMessageOf(error: unknown, fallback = GENERIC_SAFE_MESSAGE): string {
  const normalised = readFoundationError(error);
  return normalised.recognised ? normalised.safeMessage : fallback;
}

export function isSessionError(error: unknown): boolean {
  return (SESSION_ERROR_CODES as readonly string[]).includes(readFoundationError(error).code);
}

export function isRetryableError(error: unknown): boolean {
  return readFoundationError(error).retryable;
}

/** Field errors for one form path, for binding to an input. */
export function fieldErrorsFor(error: unknown, field: string): readonly FoundationFieldError[] {
  return readFoundationError(error).fieldErrors.filter((entry) => entry.field === field);
}

/** Every field path the server rejected, for focusing the first bad input. */
export function invalidFields(error: unknown): readonly string[] {
  return [...new Set(readFoundationError(error).fieldErrors.map((entry) => entry.field))];
}

// --- Rendering (SoT §10.5, §14.16) ---------------------------------------------------------

export interface ErrorPresentation {
  title: string;
  description: string;
  /** Shown so a customer can quote it. Absent when the failure never reached a service. */
  supportId: string | null;
  /** Whether to offer a retry control at all. */
  retryable: boolean;
  /** True when this must drive the session state machine rather than a toast (§12.3). */
  session: boolean;
  /** True when the right response is to fix the form, not to retry. */
  validation: boolean;
}

/**
 * Titles per code.
 *
 * Deliberately specific. "Something went wrong" for a missing entitlement sends the user to
 * support when what they need is billing; for a stale revision it sends them to support when
 * what they need is to reload. Each of these routes someone to a different next action.
 */
const TITLES: Partial<Record<FoundationErrorCode | "FOUNDATION_UNEXPECTED", string>> = {
  FOUNDATION_SESSION_EXPIRED: "Your session has expired",
  FOUNDATION_SESSION_REVOKED: "You were signed out",
  FOUNDATION_REAUTHENTICATION_REQUIRED: "Confirm it is you",
  FOUNDATION_STEP_UP_REQUIRED: "Confirm it is you",
  FOUNDATION_NOT_AUTHENTICATED: "Sign in to continue",
  FOUNDATION_NO_COMPANY: "You don't have a company yet",
  FOUNDATION_COMPANY_NOT_FOUND: "This company could not be found",
  FOUNDATION_COMPANY_ACCESS_DENIED: "You do not have access to this company",
  FOUNDATION_MEMBERSHIP_REMOVED: "You are no longer a member of this company",
  FOUNDATION_PRODUCT_GRANT_MISSING: "This product is not active for your company",
  FOUNDATION_PRODUCT_GRANT_SUSPENDED: "This product is suspended",
  FOUNDATION_PRODUCT_NOT_FOUND: "This product is no longer available",
  FOUNDATION_CONTEXT_REVISION_STALE: "This page is out of date",
  FOUNDATION_PERMISSION_DENIED: "You do not have permission",
  FOUNDATION_ENTITLEMENT_MISSING: "Not included in your plan",
  FOUNDATION_POLICY_BLOCKED: "Blocked by a company policy",
  FOUNDATION_LIMIT_EXCEEDED: "You have reached a limit",
  FOUNDATION_ACTION_APPROVAL_REQUIRED: "This needs approval first",
  FOUNDATION_VALIDATION_FAILED: "Check the highlighted fields",
  FOUNDATION_CONFLICT: "Someone else changed this",
  FOUNDATION_PRECONDITION_FAILED: "This changed while you were editing",
  FOUNDATION_NOT_FOUND: "This no longer exists",
  FOUNDATION_RATE_LIMITED: "Too many requests",
  FOUNDATION_SERVICE_DEGRADED: "Running in limited mode",
  FOUNDATION_SERVICE_UNAVAILABLE: "Temporarily unavailable",
};

const VALIDATION_CODES: readonly string[] = [
  "FOUNDATION_VALIDATION_FAILED",
  "FOUNDATION_COMMAND_INVALID_ARGUMENTS",
  "FOUNDATION_CUSTOMIZATION_VALIDATION_FAILED",
];

/**
 * The code-specific title, or null when this code has none.
 *
 * `describeError().title` always returns something renderable, which is what a surface that
 * only needs a heading wants — but it also means the caller cannot tell a *specific* title
 * apart from the generic fallback. A surface that carries its own copy (the bootstrap
 * boundary's `labels`) needs exactly that distinction: prefer an explicit product label,
 * then the specific contract title, then its own default. Returning null keeps that decision
 * structural instead of comparing against the fallback string.
 */
export function errorTitleFor(error: unknown): string | null {
  return TITLES[readFoundationError(error).code] ?? null;
}

export function describeError(error: unknown): ErrorPresentation {
  const normalised = readFoundationError(error);

  return {
    title: TITLES[normalised.code] ?? "Something went wrong",
    description: normalised.safeMessage,
    supportId: normalised.supportId.length > 0 ? normalised.supportId : null,
    retryable: normalised.retryable,
    session: (SESSION_ERROR_CODES as readonly string[]).includes(normalised.code),
    validation: VALIDATION_CODES.includes(normalised.code),
  };
}

/**
 * Maps an error onto the gate a surface should render.
 *
 * A permission failure returned from a request is the same situation as a permission gate
 * resolved up front, and rendering it as a generic error would give the user a retry button
 * for something retrying cannot fix. Returns null when the error is not a gate — a conflict
 * or a validation failure needs the page, not a state screen.
 */
export function errorFeatureState(error: unknown):
  | { state: "missing_permission"; permission: string }
  | { state: "locked_by_plan"; entitlement: string }
  | { state: "disabled_by_policy"; policyId: string }
  | { state: "degraded"; service: string; retryable: boolean }
  | { state: "unavailable" }
  | null {
  const { code, safeMessage } = readFoundationError(error);

  switch (code) {
    case "FOUNDATION_PERMISSION_DENIED":
      return { state: "missing_permission", permission: "" };
    case "FOUNDATION_ENTITLEMENT_MISSING":
      return { state: "locked_by_plan", entitlement: "" };
    case "FOUNDATION_POLICY_BLOCKED":
      return { state: "disabled_by_policy", policyId: "" };
    case "FOUNDATION_SERVICE_DEGRADED":
      return { state: "degraded", service: safeMessage, retryable: true };
    case "FOUNDATION_SERVICE_UNAVAILABLE":
    case "FOUNDATION_PRODUCT_GRANT_MISSING":
    case "FOUNDATION_PRODUCT_GRANT_SUSPENDED":
      return { state: "unavailable" };
    default:
      return null;
  }
}
