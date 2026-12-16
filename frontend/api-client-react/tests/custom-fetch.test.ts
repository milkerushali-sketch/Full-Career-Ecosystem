import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, ApiNetworkError, customFetch } from "../src/custom-fetch";

async function withMockFetch(
  implementation: typeof fetch,
  run: () => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = implementation;
  try {
    await run();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("maps invalid login without displaying raw response content", async () => {
  await withMockFetch(async () => new Response(
    JSON.stringify({ error: "Invalid email or password" }),
    { status: 401, headers: { "content-type": "application/json" } },
  ), async () => {
    await assert.rejects(
      customFetch("/api/auth/login", { method: "POST", body: "{}" }),
      (error: unknown) => error instanceof ApiError && error.message === "Email or password is incorrect.",
    );
  });
});

test("classifies an API 404 and does not display an HTML error page", async () => {
  await withMockFetch(async () => new Response(
    "<html><body>Express internal routing details</body></html>",
    { status: 404, headers: { "content-type": "text/html", "x-request-id": "req-test-404" } },
  ), async () => {
    await assert.rejects(
      customFetch("/api/missing"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "API_ENDPOINT_NOT_FOUND" &&
        error.message === "This service endpoint is currently unavailable." &&
        error.requestId === "req-test-404" &&
        !error.message.includes("Express"),
    );
  });
});

test("keeps internal server details out of user-facing messages", async () => {
  await withMockFetch(async () => new Response(
    "<pre>Failed query: select secret_column from private_table</pre>",
    { status: 500, headers: { "content-type": "text/html" } },
  ), async () => {
    await assert.rejects(
      customFetch("/api/students/profile"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.message === "We couldn't complete your request due to a server issue. Please try again." &&
        !error.message.includes("secret_column"),
    );
  });
});

test("turns fetch rejection into a friendly network error", async () => {
  await withMockFetch(async () => {
    throw new TypeError("fetch failed with private transport detail");
  }, async () => {
    await assert.rejects(
      customFetch("/api/healthz"),
      (error: unknown) =>
        error instanceof ApiNetworkError &&
        error.message === "We cannot connect to the server. Please try again shortly.",
    );
  });
});

test("classifies an aborted timeout signal as a request timeout", async () => {
  const timeout = new DOMException("deadline exceeded", "TimeoutError");
  await withMockFetch(async (_input, init) => {
    throw init?.signal?.reason ?? timeout;
  }, async () => {
    await assert.rejects(
      customFetch("/api/healthz", { signal: AbortSignal.abort(timeout) }),
      (error: unknown) =>
        error instanceof ApiNetworkError &&
        error.code === "REQUEST_TIMEOUT" &&
        error.message === "The server took too long to respond. Please try again.",
    );
  });
});
