import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import { sendApiError } from "./httpErrors";

export interface JwtPayload {
  userId: number;
  role: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
    }
  }
}

const JWT_SECRET = process.env.SESSION_SECRET;
if (!JWT_SECRET) {
  throw new Error("SESSION_SECRET environment variable must be set");
}
const JWT_EXPIRES_IN = "7d";

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET!, { expiresIn: JWT_EXPIRES_IN });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET!) as JwtPayload;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    sendApiError(req, res, 401, "AUTH_REQUIRED", "Please sign in to continue.");
    return;
  }
  const token = authHeader.slice(7);
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    sendApiError(req, res, 401, "SESSION_EXPIRED", "Your session has expired. Please sign in again.");
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      sendApiError(req, res, 401, "AUTH_REQUIRED", "Please sign in to continue.");
      return;
    }
    if (!roles.includes(req.user.role)) {
      sendApiError(req, res, 403, "FORBIDDEN", "You do not have permission to access this resource.");
      return;
    }
    next();
  };
}
