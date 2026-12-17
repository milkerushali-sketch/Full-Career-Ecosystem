import { randomUUID } from "node:crypto";
import type { ErrorRequestHandler, Request, Response } from "express";
import { logger } from "./logger";

export type FieldErrors = Record<string, string[]>;
export type AuthFailureStage =
  | "request_validation"
  | "user_lookup"
  | "password_verification"
  | "token_signing";

declare global {
  namespace Express {
    interface Request {
      authFailureStage?: AuthFailureStage;
    }
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fieldErrors?: FieldErrors,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

function requestIdOf(req: Request): string {
  const requestId = (req as Request & { id?: string | number }).id;
  return requestId ? String(requestId) : randomUUID();
}

export function sendApiError(
  req: Request,
  res: Response,
  status: number,
  code: string,
  message: string,
  fieldErrors?: FieldErrors,
): void {
  const requestId = requestIdOf(req);
  res.status(status).json({
    error: message,
    code,
    status,
    requestId,
    ...(fieldErrors ? { fieldErrors } : {}),
  });
}

function getErrorCode(error: unknown): string | undefined {
  const visited = new Set<object>();
  let current = error;

  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    if (visited.has(current)) return undefined;
    visited.add(current);

    const wrapped = current as { code?: unknown; cause?: unknown };
    if (typeof wrapped.code === "string") return wrapped.code;
    current = wrapped.cause;
  }

  return undefined;
}

function sanitizeDiagnostic(value: string, maxLength: number): string {
  return value
    .replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "[REDACTED_DATABASE_URL]")
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_TOKEN]")
    .replace(/\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}/g, "[REDACTED_PASSWORD_HASH]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(
      /\b(password|passwd|token|secret|authorization|cookie|api[_-]?key)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1$2[REDACTED]",
    )
    .replace(/(\bparams?\s*:\s*)[^\r\n]*/gi, "$1[REDACTED]")
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, maxLength);
}

export function getSafeErrorDiagnostics(error: unknown): {
  errorName: string;
  errorMessage: string;
  errorStack?: string;
  errorCauses?: Array<{
    errorName: string;
    errorMessage: string;
    errorStack?: string;
    postgresErrorCode?: string;
    postgresSchema?: string;
    postgresTable?: string;
    postgresColumn?: string;
    postgresConstraint?: string;
  }>;
  postgresErrorCode?: string;
  postgresSchema?: string;
  postgresTable?: string;
  postgresColumn?: string;
  postgresConstraint?: string;
} {
  if (!(error instanceof Error)) {
    return {
      errorName: "UnknownError",
      errorMessage: "A non-Error value was thrown.",
    };
  }

  const describeError = (value: Error) => {
    const safeName = sanitizeDiagnostic(value.name || "Error", 100);
    const safeMessage = sanitizeDiagnostic(value.message || "No error message.", 1000);
    const stackLines = value.stack?.split(/\r?\n/) ?? [];
    const safeStack = stackLines
      .map((line, index) =>
        index === 0
          ? `${safeName}: ${safeMessage}`
          : sanitizeDiagnostic(line, 500),
      )
      .join("\n")
      .slice(0, 2500);
    const properties = value as Error & {
      code?: unknown;
      schema?: unknown;
      table?: unknown;
      column?: unknown;
      constraint?: unknown;
    };
    const safeIdentifier = (identifier: unknown): string | undefined =>
      typeof identifier === "string" && /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/.test(identifier)
        ? identifier
        : undefined;
    const postgresErrorCode =
      typeof properties.code === "string" && /^[0-9A-Z]{5}$/.test(properties.code)
        ? properties.code
        : undefined;
    const schema = safeIdentifier(properties.schema);
    const table = safeIdentifier(properties.table);
    const column = safeIdentifier(properties.column);
    const constraint = safeIdentifier(properties.constraint);

    return {
      errorName: safeName,
      errorMessage: safeMessage,
      ...(safeStack ? { errorStack: safeStack } : {}),
      ...(postgresErrorCode ? { postgresErrorCode } : {}),
      ...(schema ? { postgresSchema: schema } : {}),
      ...(table ? { postgresTable: table } : {}),
      ...(column ? { postgresColumn: column } : {}),
      ...(constraint ? { postgresConstraint: constraint } : {}),
    };
  };

  const primary = describeError(error);
  const causes: NonNullable<ReturnType<typeof getSafeErrorDiagnostics>["errorCauses"]> = [];
  const visited = new Set<Error>([error]);
  let cause = (error as Error & { cause?: unknown }).cause;

  while (cause instanceof Error && causes.length < 3 && !visited.has(cause)) {
    visited.add(cause);
    causes.push(describeError(cause));
    cause = (cause as Error & { cause?: unknown }).cause;
  }

  const postgresError = [primary, ...causes].find((item) => item.postgresErrorCode);

  return {
    ...primary,
    ...(causes.length ? { errorCauses: causes } : {}),
    ...(postgresError?.postgresErrorCode
      ? {
          postgresErrorCode: postgresError.postgresErrorCode,
          ...(postgresError.postgresSchema ? { postgresSchema: postgresError.postgresSchema } : {}),
          ...(postgresError.postgresTable ? { postgresTable: postgresError.postgresTable } : {}),
          ...(postgresError.postgresColumn ? { postgresColumn: postgresError.postgresColumn } : {}),
          ...(postgresError.postgresConstraint
            ? { postgresConstraint: postgresError.postgresConstraint }
            : {}),
        }
      : {}),
  };
}

function getValidationIssues(error: unknown): FieldErrors | undefined {
  if (!error || typeof error !== "object") return undefined;
  const issues = (error as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return undefined;

  const fields: FieldErrors = {};
  for (const issue of issues) {
    if (!issue || typeof issue !== "object") continue;
    const path = (issue as { path?: unknown }).path;
    if (!Array.isArray(path)) continue;
    const key = path.map(String).join(".") || "_form";
    fields[key] = [...(fields[key] ?? []), "Please check this value."];
  }
  return Object.keys(fields).length ? fields : undefined;
}

interface NormalizedError {
  status: number;
  code: string;
  message: string;
  fieldErrors?: FieldErrors;
}

export function normalizeHttpError(error: unknown): NormalizedError {
  if (error instanceof HttpError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
    };
  }

  const errorCode = getErrorCode(error);
  if (errorCode === "LIMIT_FILE_SIZE") {
    return { status: 413, code: "FILE_TOO_LARGE", message: "This file is too large. Choose a smaller file and try again." };
  }
  if (errorCode === "23505") {
    return { status: 409, code: "DUPLICATE_RECORD", message: "This record already exists." };
  }
  if (errorCode === "22P02") {
    return { status: 422, code: "VALIDATION_FAILED", message: "Please check the submitted information." };
  }
  if (
    errorCode === "ECONNREFUSED" ||
    errorCode === "ECONNRESET" ||
    errorCode === "ENOTFOUND" ||
    errorCode === "57P01" ||
    errorCode === "57P02" ||
    errorCode === "57P03" ||
    errorCode?.startsWith("08")
  ) {
    return { status: 503, code: "DATABASE_UNAVAILABLE", message: "The service is temporarily unavailable. Your data has not been confirmed as saved." };
  }
  if (errorCode === "ETIMEDOUT" || errorCode === "ETIME") {
    return { status: 504, code: "REQUEST_TIMEOUT", message: "The server took too long to respond. Please try again." };
  }

  const validationIssues = getValidationIssues(error);
  if (validationIssues) {
    return {
      status: 422,
      code: "VALIDATION_FAILED",
      message: "Please check the highlighted fields.",
      fieldErrors: validationIssues,
    };
  }

  if (
    error &&
    typeof error === "object" &&
    "type" in error &&
    (error as { type?: unknown }).type === "entity.parse.failed"
  ) {
    return { status: 400, code: "INVALID_JSON", message: "The request could not be read. Check the submitted information." };
  }

  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : undefined;
  if (name === "AbortError" || name === "TimeoutError") {
    return { status: 504, code: "REQUEST_TIMEOUT", message: "The server took too long to respond. Please try again." };
  }

  return { status: 500, code: "INTERNAL_ERROR", message: "We couldn't complete your request due to a server issue. Please try again." };
}

export const apiErrorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }

  const normalized = normalizeHttpError(error);
  const requestId = requestIdOf(req);
  const diagnosticCode = getErrorCode(error);
  const diagnostics = getSafeErrorDiagnostics(error);
  logger.error(
    {
      requestId,
      method: req.method,
      path: req.path,
      category: normalized.code,
      ...(req.authFailureStage ? { authFailureStage: req.authFailureStage } : {}),
      ...diagnostics,
      ...(diagnosticCode ? { diagnosticCode } : {}),
    },
    "Request failed",
  );
  res.status(normalized.status).json({
    error: normalized.message,
    code: normalized.code,
    status: normalized.status,
    requestId,
    ...(normalized.fieldErrors ? { fieldErrors: normalized.fieldErrors } : {}),
  });
};
