import { randomUUID } from "node:crypto";
import type { ErrorRequestHandler, Request, Response } from "express";
import { logger } from "./logger";

export type FieldErrors = Record<string, string[]>;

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
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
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
  logger.error(
    {
      requestId,
      method: req.method,
      path: req.path,
      category: normalized.code,
      errorName: error instanceof Error ? error.name : "UnknownError",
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
