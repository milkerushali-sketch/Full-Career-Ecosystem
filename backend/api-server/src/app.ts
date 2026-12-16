import express, { type Express } from "express";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { existsSync } from "node:fs";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { apiErrorHandler, sendApiError } from "./lib/httpErrors";

const app: Express = express();
const frontendDistPath = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "frontend",
  "placement-system",
  "dist",
  "public",
);
const frontendIndexPath = path.join(frontendDistPath, "index.html");

app.use(
  pinoHttp({
    logger,
    genReqId(req, res) {
      const incomingId = req.headers["x-request-id"];
      const requestId =
        typeof incomingId === "string" && /^[A-Za-z0-9-]{1,64}$/.test(incomingId)
          ? incomingId
          : randomUUID();
      res.setHeader("X-Request-Id", requestId);
      return requestId;
    },
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors({ exposedHeaders: ["X-Request-Id"] }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use((req, res, next) => {
  if (
    ["POST", "PUT", "PATCH"].includes(req.method) &&
    req.is(["application/json", "application/*+json"]) &&
    (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
  ) {
    sendApiError(req, res, 400, "INVALID_REQUEST", "Submit a valid JSON object.");
    return;
  }
  next();
});

app.use("/api", router);
app.use("/api", (req, res) => {
  sendApiError(req, res, 404, "API_ENDPOINT_NOT_FOUND", "This service endpoint is currently unavailable.");
});

if (existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath, { index: false }));
  app.get(/^(?!\/api(?:\/|$)).*/, (req, res, next) => {
    if (!existsSync(frontendIndexPath)) {
      next();
      return;
    }

    if (req.path.startsWith("/api")) {
      next();
      return;
    }

    res.sendFile(frontendIndexPath);
  });
}

app.use((req, res) => {
  sendApiError(req, res, 404, "ROUTE_NOT_FOUND", "The requested page could not be found.");
});

app.use(apiErrorHandler);

export default app;
