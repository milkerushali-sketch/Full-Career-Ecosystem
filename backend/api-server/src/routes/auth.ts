import { Router } from "express";
import bcrypt from "bcryptjs";
import { db } from "@workspace/db";
import { usersTable, studentProfilesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { signToken, requireAuth } from "../lib/auth";
import { logger } from "../lib/logger";
import { sendApiError } from "../lib/httpErrors";

const router = Router();

// POST /auth/login
router.post("/auth/login", async (req, res): Promise<void> => {
  req.authFailureStage = "request_validation";
  const { email, password } = req.body;
  if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
    sendApiError(req, res, 400, "INVALID_REQUEST", "Email and password are required.");
    return;
  }

  req.authFailureStage = "user_lookup";
  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email.toLowerCase().trim()));
  if (!user) {
    sendApiError(req, res, 401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
    return;
  }
  if (!user.isActive) {
    sendApiError(req, res, 401, "ACCOUNT_INACTIVE", "This account is inactive. Contact your administrator for help.");
    return;
  }

  req.authFailureStage = "password_verification";
  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    sendApiError(req, res, 401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
    return;
  }

  req.authFailureStage = "token_signing";
  const token = signToken({ userId: user.id, role: user.role, email: user.email });
  const { passwordHash: _ph, ...safeUser } = user;
  res.json({ token, user: safeUser });
});

// POST /auth/register
router.post("/auth/register", async (req, res): Promise<void> => {
  // Public registration always creates students; privileged roles require admin action
  const { name, email, password, departmentId, rollNo, batch } = req.body;
  const role = "student"; // force to student — only admins can create officer/admin accounts
  if (!name || !email || !password) {
    sendApiError(req, res, 400, "INVALID_REQUEST", "Name, email and password are required.");
    return;
  }

  const [existing] = await db.select().from(usersTable).where(eq(usersTable.email, email.toLowerCase().trim()));
  if (existing) {
    sendApiError(req, res, 409, "EMAIL_ALREADY_REGISTERED", "An account with this email already exists.");
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const [user] = await db.insert(usersTable).values({
    name: name.trim(),
    email: email.toLowerCase().trim(),
    passwordHash,
    role,
    isActive: true,
    departmentId: departmentId || null,
  }).returning();

  // Auto-create student profile
  if (user.role === "student") {
    await db.insert(studentProfilesTable).values({
      userId: user.id,
      rollNo: rollNo || null,
      batch: batch || null,
    });
  }

  logger.info({ userId: user.id, role }, "New user registered");
  const token = signToken({ userId: user.id, role: user.role, email: user.email });
  const { passwordHash: _ph, ...safeUser } = user;
  res.status(201).json({ token, user: safeUser });
});

// GET /auth/me
router.get("/auth/me", requireAuth, async (req, res): Promise<void> => {
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user!.userId));
  if (!user) {
    sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "Your account could not be found.");
    return;
  }
  const { passwordHash: _ph, ...safeUser } = user;
  res.json(safeUser);
});

// PUT /auth/account — edit name/email (the account-level fields, separate from the
// student-profile fields handled by PUT /students/profile)
router.put("/auth/account", requireAuth, async (req, res): Promise<void> => {
  const uid = req.user!.userId;
  const { name, email } = req.body;
  if (!name || !email) {
    sendApiError(req, res, 400, "INVALID_REQUEST", "Name and email are required.");
    return;
  }
  const normalizedEmail = String(email).toLowerCase().trim();

  const [conflict] = await db.select().from(usersTable).where(eq(usersTable.email, normalizedEmail));
  if (conflict && conflict.id !== uid) {
    sendApiError(req, res, 409, "EMAIL_ALREADY_REGISTERED", "An account with this email already exists.");
    return;
  }

  const [updated] = await db.update(usersTable)
    .set({ name: String(name).trim(), email: normalizedEmail })
    .where(eq(usersTable.id, uid))
    .returning();

  const token = signToken({ userId: updated.id, role: updated.role, email: updated.email });
  const { passwordHash: _ph, ...safeUser } = updated;
  res.json({ token, user: safeUser });
});

// PUT /auth/password — change password (requires the current password)
router.put("/auth/password", requireAuth, async (req, res): Promise<void> => {
  const uid = req.user!.userId;
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    sendApiError(req, res, 400, "INVALID_REQUEST", "Current and new password are required.");
    return;
  }
  if (String(newPassword).length < 6) {
    sendApiError(req, res, 422, "VALIDATION_FAILED", "The new password must be at least 6 characters.");
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, uid));
  if (!user) {
    sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "Your account could not be found.");
    return;
  }

  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) {
    sendApiError(req, res, 401, "CURRENT_PASSWORD_INVALID", "Current password is incorrect.");
    return;
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await db.update(usersTable).set({ passwordHash }).where(eq(usersTable.id, uid));

  logger.info({ userId: uid }, "Password changed");
  res.json({ success: true });
});

export default router;
