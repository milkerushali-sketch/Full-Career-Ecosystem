export type CustomFetchOptions = RequestInit & {
  responseType?: "json" | "text" | "blob" | "auto";
};

export type ErrorType<T = unknown> = ApiError<T>;

export type BodyType<T> = T;

export type AuthTokenGetter = () => Promise<string | null> | string | null;
export type AuthUnauthorizedHandler = () => void;
export type ApiFieldErrors = Record<string, string[]>;

const NO_BODY_STATUS = new Set([204, 205, 304]);
const DEFAULT_JSON_ACCEPT = "application/json, application/problem+json";

// ---------------------------------------------------------------------------
// Module-level configuration
// ---------------------------------------------------------------------------

let _baseUrl: string | null = null;
let _authTokenGetter: AuthTokenGetter | null = null;
let _authUnauthorizedHandler: AuthUnauthorizedHandler | null = null;

/**
 * Set a base URL that is prepended to every relative request URL
 * (i.e. paths that start with `/`).
 *
 * Useful for Expo bundles that need to call a remote API server.
 * Pass `null` to clear the base URL.
 */
export function setBaseUrl(url: string | null): void {
  _baseUrl = url ? url.replace(/\/+$/, "") : null;
}

/**
 * Register a getter that supplies a bearer auth token.  Before every fetch
 * the getter is invoked; when it returns a non-null string, an
 * `Authorization: Bearer <token>` header is attached to the request.
 *
 * Useful for Expo bundles making token-gated API calls.
 * Pass `null` to clear the getter.
 *
 * NOTE: This function should never be used in web applications where session
 * token cookies are automatically associated with API calls by the browser.
 */
export function setAuthTokenGetter(getter: AuthTokenGetter | null): void {
  _authTokenGetter = getter;
}

export function setAuthUnauthorizedHandler(handler: AuthUnauthorizedHandler | null): void {
  _authUnauthorizedHandler = handler;
}

function isRequest(input: RequestInfo | URL): input is Request {
  return typeof Request !== "undefined" && input instanceof Request;
}

function resolveMethod(input: RequestInfo | URL, explicitMethod?: string): string {
  if (explicitMethod) return explicitMethod.toUpperCase();
  if (isRequest(input)) return input.method.toUpperCase();
  return "GET";
}

// Use loose check for URL — some runtimes (e.g. React Native) polyfill URL
// differently, so `instanceof URL` can fail.
function isUrl(input: RequestInfo | URL): input is URL {
  return typeof URL !== "undefined" && input instanceof URL;
}

function applyBaseUrl(input: RequestInfo | URL): RequestInfo | URL {
  if (!_baseUrl) return input;
  const url = resolveUrl(input);
  // Only prepend to relative paths (starting with /)
  if (!url.startsWith("/")) return input;

  const absolute = `${_baseUrl}${url}`;
  if (typeof input === "string") return absolute;
  if (isUrl(input)) return new URL(absolute);
  return new Request(absolute, input as Request);
}

function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (isUrl(input)) return input.toString();
  return input.url;
}

function mergeHeaders(...sources: Array<HeadersInit | undefined>): Headers {
  const headers = new Headers();

  for (const source of sources) {
    if (!source) continue;
    new Headers(source).forEach((value, key) => {
      headers.set(key, value);
    });
  }

  return headers;
}

function getMediaType(headers: Headers): string | null {
  const value = headers.get("content-type");
  return value ? value.split(";", 1)[0].trim().toLowerCase() : null;
}

function isJsonMediaType(mediaType: string | null): boolean {
  return mediaType === "application/json" || Boolean(mediaType?.endsWith("+json"));
}

function isTextMediaType(mediaType: string | null): boolean {
  return Boolean(
    mediaType &&
      (mediaType.startsWith("text/") ||
        mediaType === "application/xml" ||
        mediaType === "text/xml" ||
        mediaType.endsWith("+xml") ||
        mediaType === "application/x-www-form-urlencoded"),
  );
}

// Use strict equality: in browsers, `response.body` is `null` when the
// response genuinely has no content.  In React Native, `response.body` is
// always `undefined` because the ReadableStream API is not implemented —
// even when the response carries a full payload readable via `.text()` or
// `.json()`.  Loose equality (`== null`) matches both `null` and `undefined`,
// which causes every React Native response to be treated as empty.
function hasNoBody(response: Response, method: string): boolean {
  if (method === "HEAD") return true;
  if (NO_BODY_STATUS.has(response.status)) return true;
  if (response.headers.get("content-length") === "0") return true;
  if (response.body === null) return true;
  return false;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
}

function getStringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;

  const candidate = (value as Record<string, unknown>)[key];
  if (typeof candidate !== "string") return undefined;

  const trimmed = candidate.trim();
  return trimmed === "" ? undefined : trimmed;
}

function getFieldErrors(data: unknown): ApiFieldErrors | undefined {
  if (!data || typeof data !== "object") return undefined;
  const fieldErrors = (data as Record<string, unknown>).fieldErrors;
  if (!fieldErrors || typeof fieldErrors !== "object" || Array.isArray(fieldErrors)) return undefined;

  const result: ApiFieldErrors = {};
  for (const [field, messages] of Object.entries(fieldErrors)) {
    if (Array.isArray(messages)) {
      result[field] = messages.filter((message): message is string => typeof message === "string");
    } else if (typeof messages === "string") {
      result[field] = [messages];
    }
  }
  return Object.keys(result).length ? result : undefined;
}

function friendlyApiMessage(status: number, code: string, url: string): string {
  if (code === "INVALID_CREDENTIALS" || (status === 401 && /\/auth\/login(?:[?#]|$)/.test(url))) {
    return "Email or password is incorrect.";
  }

  const messages: Record<string, string> = {
    ACCOUNT_INACTIVE: "This account is inactive. Contact your administrator for help.",
    SESSION_EXPIRED: "Your session has expired. Please sign in again.",
    AUTH_REQUIRED: "Please sign in to continue.",
    FORBIDDEN: "You do not have permission to access this resource.",
    API_ENDPOINT_NOT_FOUND: "This service endpoint is currently unavailable.",
    RESOURCE_NOT_FOUND: "The requested record could not be found.",
    EXTERNAL_PROFILE_NOT_FOUND: "The requested profile could not be found on that platform.",
    INVALID_REQUEST: "Please check the submitted information.",
    INVALID_JSON: "The request could not be read. Please check the submitted information.",
    VALIDATION_FAILED: "Please check the highlighted fields.",
    DUPLICATE_RECORD: "This record already exists.",
    EMAIL_ALREADY_REGISTERED: "An account with this email already exists. Sign in or use another email.",
    RATE_LIMITED: "Too many requests. Please wait a moment and try again.",
    DATABASE_UNAVAILABLE: "The service is temporarily unavailable. Your data has not been confirmed as saved.",
    UPSTREAM_UNAVAILABLE: "We could not retrieve information from the connected platform. Please try again.",
    UPSTREAM_TIMEOUT: "The connected platform took too long to respond. Please try again.",
    REQUEST_TIMEOUT: "The server took too long to respond. Please try again.",
    INTEGRATION_UNAVAILABLE: "This platform integration is not currently supported.",
    GITHUB_OAUTH_UNAVAILABLE: "GitHub sign-in is currently unavailable. Please try again later.",
    CURRENT_PASSWORD_INVALID: "Current password is incorrect.",
    INVALID_FILE_TYPE: "Please upload a PDF file.",
    INVALID_RESUME_FILE: "We couldn't read this PDF. Upload a valid text-based PDF.",
    FILE_TOO_LARGE: "This file is too large. Choose a smaller file and try again.",
  };
  if (messages[code]) return messages[code];

  switch (status) {
    case 400:
    case 422:
      return "Please check the submitted information.";
    case 408:
      return "The server took too long to respond. Please try again.";
    case 401:
      return "Your session has expired. Please sign in again.";
    case 403:
      return "You do not have permission to access this resource.";
    case 404:
      return "The requested record or page could not be found.";
    case 413:
      return "This file is too large. Choose a smaller file and try again.";
    case 409:
      return "This record conflicts with existing information.";
    case 429:
      return "Too many requests. Please wait a moment and try again.";
    case 502:
      return "We could not retrieve information from the connected service. Please try again.";
    case 503:
      return "The service is temporarily unavailable. Your data has not been confirmed as saved.";
    case 504:
      return "The server took too long to respond. Please try again.";
    default:
      return "We couldn't complete your request due to a server issue. Please try again.";
  }
}

export class ApiError<T = unknown> extends Error {
  readonly name = "ApiError";
  readonly status: number;
  readonly statusText: string;
  readonly data: T | null;
  readonly code: string;
  readonly requestId: string | null;
  readonly fieldErrors?: ApiFieldErrors;
  readonly headers: Headers;
  readonly response: Response;
  readonly method: string;
  readonly url: string;

  constructor(
    response: Response,
    data: T | null,
    requestInfo: { method: string; url: string },
  ) {
    const bodyCode = getStringField(data, "code");
    const legacyError = getStringField(data, "error");
    const code = bodyCode ??
      (response.status === 404
        ? legacyError ? "RESOURCE_NOT_FOUND" : "API_ENDPOINT_NOT_FOUND"
        : response.status === 401 && /\/auth\/login(?:[?#]|$)/.test(requestInfo.url)
          ? "INVALID_CREDENTIALS"
          : "");
    super(friendlyApiMessage(response.status, code, requestInfo.url));
    Object.setPrototypeOf(this, new.target.prototype);

    this.status = response.status;
    this.statusText = response.statusText;
    this.data = data;
    this.code = code;
    this.requestId = getStringField(data, "requestId") ?? response.headers.get("x-request-id");
    this.fieldErrors = getFieldErrors(data);
    this.headers = response.headers;
    this.response = response;
    this.method = requestInfo.method;
    this.url = response.url || requestInfo.url;
  }
}

export class ApiNetworkError extends Error {
  readonly name = "ApiNetworkError";
  readonly code: "NETWORK_UNAVAILABLE" | "REQUEST_TIMEOUT";

  constructor(timedOut: boolean) {
    super(
      timedOut
        ? "The server took too long to respond. Please try again."
        : "We cannot connect to the server. Please try again shortly.",
    );
    Object.setPrototypeOf(this, new.target.prototype);
    this.code = timedOut ? "REQUEST_TIMEOUT" : "NETWORK_UNAVAILABLE";
  }
}

export class ResponseParseError extends Error {
  readonly name = "ResponseParseError";
  readonly status: number;
  readonly statusText: string;
  readonly requestId: string | null;
  readonly headers: Headers;
  readonly response: Response;
  readonly method: string;
  readonly url: string;
  readonly rawBody: string;
  readonly cause: unknown;

  constructor(
    response: Response,
    rawBody: string,
    cause: unknown,
    requestInfo: { method: string; url: string },
  ) {
    super("The server returned an unreadable response. Please try again.");
    Object.setPrototypeOf(this, new.target.prototype);

    this.status = response.status;
    this.statusText = response.statusText;
    this.requestId = response.headers.get("x-request-id");
    this.headers = response.headers;
    this.response = response;
    this.method = requestInfo.method;
    this.url = response.url || requestInfo.url;
    this.rawBody = rawBody;
    this.cause = cause;
  }
}

export function getUserFriendlyErrorMessage(error: unknown, fallback?: string): string {
  if (error instanceof ApiError) {
    return error.requestId ? `${error.message} (Reference: ${error.requestId})` : error.message;
  }
  if (error instanceof ResponseParseError) {
    return error.requestId ? `${error.message} (Reference: ${error.requestId})` : error.message;
  }
  if (error instanceof ApiNetworkError) {
    return error.message;
  }
  return fallback ?? "We couldn't complete your request. Please try again.";
}

async function parseJsonBody(
  response: Response,
  requestInfo: { method: string; url: string },
): Promise<unknown> {
  const raw = await response.text();
  const normalized = stripBom(raw);

  if (normalized.trim() === "") {
    return null;
  }

  try {
    return JSON.parse(normalized);
  } catch (cause) {
    throw new ResponseParseError(response, raw, cause, requestInfo);
  }
}

async function parseErrorBody(response: Response, method: string): Promise<unknown> {
  if (hasNoBody(response, method)) {
    return null;
  }

  const mediaType = getMediaType(response.headers);

  // Fall back to text when blob() is unavailable (e.g. some React Native builds).
  if (mediaType && !isJsonMediaType(mediaType) && !isTextMediaType(mediaType)) {
    return typeof response.blob === "function" ? response.blob() : response.text();
  }

  const raw = await response.text();
  const normalized = stripBom(raw);
  const trimmed = normalized.trim();

  if (trimmed === "") {
    return null;
  }

  if (isJsonMediaType(mediaType) || looksLikeJson(normalized)) {
    try {
      return JSON.parse(normalized);
    } catch {
      return raw;
    }
  }

  return raw;
}

function inferResponseType(response: Response): "json" | "text" | "blob" {
  const mediaType = getMediaType(response.headers);

  if (isJsonMediaType(mediaType)) return "json";
  if (isTextMediaType(mediaType) || mediaType == null) return "text";
  return "blob";
}

async function parseSuccessBody(
  response: Response,
  responseType: "json" | "text" | "blob" | "auto",
  requestInfo: { method: string; url: string },
): Promise<unknown> {
  if (hasNoBody(response, requestInfo.method)) {
    return null;
  }

  const effectiveType =
    responseType === "auto" ? inferResponseType(response) : responseType;

  switch (effectiveType) {
    case "json":
      return parseJsonBody(response, requestInfo);

    case "text": {
      const text = await response.text();
      return text === "" ? null : text;
    }

    case "blob":
      if (typeof response.blob !== "function") {
        throw new TypeError(
          "Blob responses are not supported in this runtime. " +
            "Use responseType \"json\" or \"text\" instead.",
        );
      }
      return response.blob();
  }
}

export async function customFetch<T = unknown>(
  input: RequestInfo | URL,
  options: CustomFetchOptions = {},
): Promise<T> {
  input = applyBaseUrl(input);
  const { responseType = "auto", headers: headersInit, ...init } = options;

  const method = resolveMethod(input, init.method);

  if (init.body != null && (method === "GET" || method === "HEAD")) {
    throw new TypeError(`customFetch: ${method} requests cannot have a body.`);
  }

  const headers = mergeHeaders(isRequest(input) ? input.headers : undefined, headersInit);

  if (
    typeof init.body === "string" &&
    !headers.has("content-type") &&
    looksLikeJson(init.body)
  ) {
    headers.set("content-type", "application/json");
  }

  if (responseType === "json" && !headers.has("accept")) {
    headers.set("accept", DEFAULT_JSON_ACCEPT);
  }

  // Attach bearer token when an auth getter is configured and no
  // Authorization header has been explicitly provided.
  if (_authTokenGetter && !headers.has("authorization")) {
    const token = await _authTokenGetter();
    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }
  }

  const requestInfo = { method, url: resolveUrl(input) };

  let response: Response;
  try {
    response = await fetch(input, { ...init, method, headers });
  } catch (error) {
    const name = error && typeof error === "object" ? (error as { name?: unknown }).name : undefined;
    if (name === "TimeoutError") throw new ApiNetworkError(true);
    if (init.signal?.aborted || name === "AbortError") throw error;
    throw new ApiNetworkError(false);
  }

  if (!response.ok) {
    const errorData = await parseErrorBody(response, method);
    const isPublicAuthRequest = /\/auth\/(?:login|register)(?:[?#]|$)/.test(requestInfo.url);
    if (response.status === 401 && headers.has("authorization") && !isPublicAuthRequest) {
      _authUnauthorizedHandler?.();
    }
    throw new ApiError(response, errorData, requestInfo);
  }

  return (await parseSuccessBody(response, responseType, requestInfo)) as T;
}
