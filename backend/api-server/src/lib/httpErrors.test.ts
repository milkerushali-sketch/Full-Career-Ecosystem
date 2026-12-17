import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import {
  getSafeErrorDiagnostics,
  HttpError,
  normalizeHttpError,
  sendApiError,
} from "./httpErrors";

test("keeps explicitly classified errors structured and user-safe", () => {
  const result = normalizeHttpError(
    new HttpError(403, "FORBIDDEN", "You do not have permission to access this resource."),
  );

  assert.equal(result.status, 403);
  assert.equal(result.code, "FORBIDDEN");
  assert.equal(result.message, "You do not have permission to access this resource.");
});

test("maps database outages without returning database diagnostics", () => {
  const databaseError = Object.assign(new Error("connection failed with private connection details"), {
    code: "ECONNREFUSED",
  });
  const result = normalizeHttpError(databaseError);

  assert.equal(result.status, 503);
  assert.equal(result.code, "DATABASE_UNAVAILABLE");
  assert.match(result.message, /temporarily unavailable/);
  assert.equal(result.message.includes("private connection details"), false);
});

test("classifies database outages wrapped by a query client", () => {
  const cause = Object.assign(new Error("connection refused"), { code: "ECONNRESET" });
  const wrapped = new Error("Query failed", { cause });

  const result = normalizeHttpError(wrapped);

  assert.equal(result.status, 503);
  assert.equal(result.code, "DATABASE_UNAVAILABLE");
});

test("maps duplicate records and validation issues to actionable responses", () => {
  const duplicate = normalizeHttpError(Object.assign(new Error("duplicate key"), { code: "23505" }));
  const validation = normalizeHttpError({
    issues: [{ path: ["email"], message: "Invalid email address" }],
  });

  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.code, "DUPLICATE_RECORD");
  assert.equal(validation.status, 422);
  assert.deepEqual(validation.fieldErrors, { email: ["Please check this value."] });
});

test("classifies malformed JSON and request timeouts", () => {
  const malformed = normalizeHttpError(Object.assign(new SyntaxError("parser detail"), {
    type: "entity.parse.failed",
  }));
  const timeout = normalizeHttpError(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));

  assert.equal(malformed.status, 400);
  assert.equal(malformed.code, "INVALID_JSON");
  assert.equal(timeout.status, 504);
  assert.equal(timeout.code, "REQUEST_TIMEOUT");
});

test("does not expose SQL details for unexpected server errors", () => {
  const result = normalizeHttpError(new Error("Failed query: select secret_column from private_table"));

  assert.equal(result.status, 500);
  assert.equal(result.code, "INTERNAL_ERROR");
  assert.equal(result.message.includes("secret_column"), false);
});

test("redacts sensitive values from logged error diagnostics", () => {
  const error = new Error(
    "Database failed for alice@example.com: postgresql://user:pass@db.example/app?token=private params: alice@example.com",
  );
  const diagnostics = getSafeErrorDiagnostics(error);
  const serialized = JSON.stringify(diagnostics);

  assert.equal(diagnostics.errorName, "Error");
  assert.equal(serialized.includes("alice@example.com"), false);
  assert.equal(serialized.includes("postgresql://"), false);
  assert.equal(serialized.includes("private"), false);
  assert.match(serialized, /REDACTED_EMAIL/);
  assert.match(serialized, /REDACTED_DATABASE_URL/);
});

test("reports nested PostgreSQL diagnostics without logging query parameters", () => {
  const databaseError = Object.assign(
    new Error("column password_hash does not exist"),
    {
      code: "42703",
      schema: "public",
      table: "users",
      column: "password_hash",
    },
  );
  const error = Object.assign(
    new Error(
      "Failed query: select * from users where email = $1 params: alice@example.com",
      { cause: databaseError },
    ),
    { code: "DRIZZLE_ERROR" },
  );
  const diagnostics = getSafeErrorDiagnostics(error);
  const serialized = JSON.stringify(diagnostics);

  assert.equal(diagnostics.postgresErrorCode, "42703");
  assert.equal(diagnostics.postgresSchema, "public");
  assert.equal(diagnostics.postgresTable, "users");
  assert.equal(diagnostics.postgresColumn, "password_hash");
  assert.equal(serialized.includes("alice@example.com"), false);
  assert.equal(serialized.includes("params: [REDACTED]"), true);
  assert.match(serialized, /column password_hash does not exist/);
});

test("returns a request-correlated structured error envelope", () => {
  let status = 0;
  let body: Record<string, unknown> | undefined;
  const req = { id: "request-test-123" } as Request;
  const res = {
    status(value: number) {
      status = value;
      return this;
    },
    json(value: Record<string, unknown>) {
      body = value;
      return this;
    },
  } as unknown as Response;

  sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "The requested record could not be found.");

  assert.equal(status, 404);
  assert.deepEqual(body, {
    error: "The requested record could not be found.",
    code: "RESOURCE_NOT_FOUND",
    status: 404,
    requestId: "request-test-123",
  });
});
