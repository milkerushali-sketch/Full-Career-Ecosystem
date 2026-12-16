import { Router } from "express";
import { db } from "@workspace/db";
import { AcceptSkillSuggestionBody, AddSkillBody } from "@workspace/api-zod";
import {
  usersTable,
  studentProfilesTable,
  semesterRecordsTable,
  skillsTable,
  skillSuggestionsTable,
  projectsTable,
  internshipsTable,
  certificationsTable,
  codingProfilesTable,
  aiAnalysesTable,
  companiesTable,
  notificationsTable,
  interviewsTable,
  departmentsTable,
} from "@workspace/db";
import { eq, and, sql } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { sendApiError } from "../lib/httpErrors";
import { computeAIAnalysis } from "../lib/ai";
import jwt from "jsonwebtoken";
import {
  encryptSecret,
  integrationUnavailable,
  pendingPlatform,
  notLinkedPlatform,
  revokeGitHubToken,
  normalizeProfileUrl,
  failedPlatform,
  isValidPlatformUsername,
  syncCodeforces,
  syncGitHub,
  syncLeetCode,
  type CodingProfileSyncData,
  type PlatformSync,
} from "../lib/codingProfiles";
import {
  mergeSkillEvidence,
  normalizeSkillName,
  projectTechStackEvidence,
  isSkillEvidence,
  isSuggestionEvidence,
  type SkillSuggestionEvidence,
} from "../lib/skillSuggestions";

const router = Router();

function defaultCodingProfileSyncData(): CodingProfileSyncData {
  return {
    github: notLinkedPlatform(),
    leetcode: notLinkedPlatform(),
    hackerrank: notLinkedPlatform(),
    codeforces: notLinkedPlatform(),
    duolingo: notLinkedPlatform(),
  };
}

function codingProfileSyncData(
  row: typeof codingProfilesTable.$inferSelect | undefined,
): CodingProfileSyncData {
  const stored = (row?.syncData as CodingProfileSyncData) ?? {};
  const syncData = { ...defaultCodingProfileSyncData(), ...stored };
  const linkedPlatforms = [
    ["github", row?.githubUsername, "GitHub Official OAuth and REST API"],
    ["leetcode", row?.leetcodeUsername, "LeetCode unofficial public GraphQL"],
    ["hackerrank", row?.hackerrankUsername, "HackerRank integration"],
    ["codeforces", row?.codeforcesUsername, "Codeforces Official Public API"],
    ["duolingo", row?.duolingoUsername, "Duolingo integration"],
  ] as const;
  for (const [platform, username, source] of linkedPlatforms) {
    if (username && !stored[platform]) syncData[platform] = pendingPlatform(source);
  }
  return syncData;
}

function syncedStat(syncData: CodingProfileSyncData, platform: keyof CodingProfileSyncData, key: string): number | null {
  const sync = syncData[platform];
  if (sync?.lastSyncStatus !== "SUCCESS" || !sync.accountExists) return null;
  const value = sync.stats[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function syncSkillSuggestionsForStudent(userId: number): Promise<void> {
  const [[codingProfile], projects, skills] = await Promise.all([
    db.select().from(codingProfilesTable).where(eq(codingProfilesTable.userId, userId)),
    db.select().from(projectsTable).where(eq(projectsTable.userId, userId)),
    db.select({ name: skillsTable.name }).from(skillsTable).where(eq(skillsTable.userId, userId)),
  ]);
  const syncData = (codingProfile?.syncData as CodingProfileSyncData) ?? {};
  const githubSync = syncData.github;
  const githubCandidates = githubSync?.lastSyncStatus === "SUCCESS" && githubSync.accountExists &&
      Array.isArray(githubSync.skillEvidence)
    ? githubSync.skillEvidence
        .filter((evidence) =>
          isSkillEvidence(evidence) &&
          evidence.source === "GITHUB_REPOSITORY_LANGUAGE" &&
          evidence.name.trim().length > 0,
        )
        .map((evidence) => ({
          ...evidence,
          sourceLabel: evidence.sourceLabel || "GitHub repository language",
        }))
    : [];
  const projectEvidence = projects.flatMap((project) =>
    projectTechStackEvidence(
      project.techStack,
      project.githubUrl ?? project.liveUrl ?? null,
    ),
  );
  const evidenceByName = new Map<string, {
    name: string;
    category: string;
    evidence: SkillSuggestionEvidence[];
  }>();

  const allEvidence = [
    ...githubCandidates,
    ...projectEvidence,
  ];
  const existingSkillNames = new Set(skills.map((skill) => normalizeSkillName(skill.name)));
  for (const candidate of allEvidence) {
    const name = candidate.name.trim().replace(/\s+/g, " ");
    const normalizedName = normalizeSkillName(name);
    if (!normalizedName || normalizedName.length > 80 || existingSkillNames.has(normalizedName)) continue;
    const group = evidenceByName.get(normalizedName) ?? {
      name,
      category: candidate.category,
      evidence: [],
    };
    group.evidence.push({
      source: candidate.source,
      sourceReference: candidate.sourceReference,
      sourceLabel: candidate.sourceLabel,
    });
    evidenceByName.set(normalizedName, group);
  }

  for (const [normalizedName, candidate] of evidenceByName) {
    await db.transaction(async (tx) => {
      await tx.select({ id: usersTable.id })
        .from(usersTable)
        .where(eq(usersTable.id, userId))
        .for("update");
      const currentSkills = await tx
        .select({ name: skillsTable.name })
        .from(skillsTable)
        .where(eq(skillsTable.userId, userId));
      if (currentSkills.some((skill) => normalizeSkillName(skill.name) === normalizedName)) return;

      const [existing] = await tx
        .select()
        .from(skillSuggestionsTable)
        .where(and(
          eq(skillSuggestionsTable.userId, userId),
          eq(skillSuggestionsTable.normalizedName, normalizedName),
        ))
        .for("update");

      if (existing) {
        if (existing.status === "PENDING") {
          await tx.update(skillSuggestionsTable)
            .set({
              name: candidate.name,
              category: candidate.category,
              evidence: mergeSkillEvidence(existing.evidence, candidate.evidence),
              updatedAt: new Date(),
            })
            .where(eq(skillSuggestionsTable.id, existing.id));
        }
        return;
      }

      await tx.insert(skillSuggestionsTable)
        .values({
          userId,
          name: candidate.name,
          normalizedName,
          category: candidate.category,
          evidence: candidate.evidence,
        })
        .onConflictDoNothing();
    });
  }
}

router.get(
  "/students/departments",
  requireAuth,
  requireRole("student"),
  async (_req, res): Promise<void> => {
    const departments = await db
      .select({ id: departmentsTable.id, name: departmentsTable.name })
      .from(departmentsTable)
      .orderBy(departmentsTable.name);
    res.json(departments);
  },
);

// ── GET /students/dashboard ──────────────────────────────────────────────────
router.get(
  "/students/dashboard",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;

    const [
      [profile],
      skills,
      projects,
      certs,
      internships,
      interviews,
      notifications,
    ] = await Promise.all([
      db
        .select()
        .from(studentProfilesTable)
        .where(eq(studentProfilesTable.userId, uid)),
      db.select().from(skillsTable).where(eq(skillsTable.userId, uid)),
      db.select().from(projectsTable).where(eq(projectsTable.userId, uid)),
      db
        .select()
        .from(certificationsTable)
        .where(eq(certificationsTable.userId, uid)),
      db
        .select()
        .from(internshipsTable)
        .where(eq(internshipsTable.userId, uid)),
      db
        .select()
        .from(interviewsTable)
        .where(
          and(
            eq(interviewsTable.studentId, uid),
            eq(interviewsTable.status, "scheduled"),
          ),
        ),
      db
        .select()
        .from(notificationsTable)
        .where(
          and(
            eq(notificationsTable.userId, uid),
            eq(notificationsTable.isRead, false),
          ),
        ),
    ]);

    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, uid));
    const companies = await db.select().from(companiesTable);
    const eligibleCount = companies.filter((c) => {
      const cgpa = parseFloat(profile?.cgpa ?? "0");
      return (
        cgpa >= parseFloat(c.minCGPARequired) &&
        (profile?.backlogs ?? 0) <= c.maxBacklogs
      );
    }).length;

    const [lastAnalysis] = await db
      .select()
      .from(aiAnalysesTable)
      .where(eq(aiAnalysesTable.userId, uid))
      .orderBy(sql`${aiAnalysesTable.analysisDate} DESC`)
      .limit(1);

    const profileData = {
      id: profile?.id ?? 0,
      userId: uid,
      name: user?.name ?? "",
      email: user?.email ?? "",
      rollNo: profile?.rollNo ?? null,
      phone: profile?.phone ?? null,
      department: null as string | null,
      batch: profile?.batch ?? null,
      cgpa: profile?.cgpa ? parseFloat(profile.cgpa) : null,
      backlogs: profile?.backlogs ?? 0,
      address: profile?.address ?? null,
      bio: profile?.bio ?? null,
      linkedinUrl: profile?.linkedinUrl ?? null,
      resumeUrl: profile?.resumeUrl ?? null,
      photoUrl: profile?.photoUrl ?? null,
    };

    res.json({
      profile: profileData,
      readinessScore: lastAnalysis
        ? parseFloat(lastAnalysis.readinessScore)
        : 0,
      skillCount: skills.length,
      projectCount: projects.length,
      certificationCount: certs.length,
      internshipCount: internships.length,
      upcomingInterviews: interviews.length,
      recentNotifications: notifications.length,
      eligibleCompanyCount: eligibleCount,
    });
  },
);

// ── GET /students/profile ────────────────────────────────────────────────────
router.get(
  "/students/profile",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const [[user], [profile], [department]] = await Promise.all([
      db.select().from(usersTable).where(eq(usersTable.id, uid)),
      db
        .select()
        .from(studentProfilesTable)
        .where(eq(studentProfilesTable.userId, uid)),
      db
        .select()
        .from(departmentsTable)
        .innerJoin(usersTable, eq(usersTable.departmentId, departmentsTable.id))
        .where(eq(usersTable.id, uid)),
    ]);

    if (!user) {
      sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "Your account could not be found.");
      return;
    }

    res.json({
      id: profile?.id ?? 0,
      userId: uid,
      name: user.name,
      email: user.email,
      rollNo: profile?.rollNo ?? null,
      phone: profile?.phone ?? null,
      department: department?.departments.name ?? null,
      departmentId: user.departmentId ?? null,
      batch: profile?.batch ?? null,
      cgpa: profile?.cgpa ? parseFloat(profile.cgpa) : null,
      backlogs: profile?.backlogs ?? 0,
      address: profile?.address ?? null,
      bio: profile?.bio ?? null,
      linkedinUrl: profile?.linkedinUrl ?? null,
      resumeUrl: profile?.resumeUrl ?? null,
      photoUrl: profile?.photoUrl ?? null,
    });
  },
);

// ── PUT /students/profile ────────────────────────────────────────────────────
router.put(
  "/students/profile",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const {
      rollNo,
      batch,
      departmentId,
      phone,
      address,
      bio,
      linkedinUrl,
      photoUrl,
    } = req.body;

    const [existing] = await db
      .select()
      .from(studentProfilesTable)
      .where(eq(studentProfilesTable.userId, uid));
    let profile;
    if (existing) {
      [profile] = await db
        .update(studentProfilesTable)
        .set({ rollNo, batch, phone, address, bio, linkedinUrl, photoUrl })
        .where(eq(studentProfilesTable.userId, uid))
        .returning();
    } else {
      [profile] = await db
        .insert(studentProfilesTable)
        .values({
          userId: uid,
          rollNo,
          batch,
          phone,
          address,
          bio,
          linkedinUrl,
          photoUrl,
        })
        .returning();
    }

    const [updatedUser] = await db
      .update(usersTable)
      .set({ departmentId: departmentId ?? null })
      .where(eq(usersTable.id, uid))
      .returning();
    const [department] = updatedUser.departmentId
      ? await db
          .select()
          .from(departmentsTable)
          .where(eq(departmentsTable.id, updatedUser.departmentId))
      : [];

    res.json({
      id: profile.id,
      userId: uid,
      name: updatedUser.name,
      email: updatedUser.email,
      rollNo: profile.rollNo ?? null,
      phone: profile.phone ?? null,
      department: department?.name ?? null,
      departmentId: updatedUser.departmentId ?? null,
      batch: profile.batch ?? null,
      cgpa: profile.cgpa ? parseFloat(profile.cgpa) : null,
      backlogs: profile.backlogs ?? 0,
      address: profile.address ?? null,
      bio: profile.bio ?? null,
      linkedinUrl: profile.linkedinUrl ?? null,
      resumeUrl: profile.resumeUrl ?? null,
      photoUrl: profile.photoUrl ?? null,
    });
  },
);

// ── GET /students/academics ──────────────────────────────────────────────────
router.get(
  "/students/academics",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const [[profile], semesters] = await Promise.all([
      db
        .select()
        .from(studentProfilesTable)
        .where(eq(studentProfilesTable.userId, uid)),
      db
        .select()
        .from(semesterRecordsTable)
        .where(eq(semesterRecordsTable.userId, uid))
        .orderBy(semesterRecordsTable.semester),
    ]);
    res.json({
      cgpa: profile?.cgpa ? parseFloat(profile.cgpa) : 0,
      backlogs: profile?.backlogs ?? 0,
      semesters: semesters.map((s) => ({
        id: s.id,
        semester: s.semester,
        sgpa: parseFloat(s.sgpa),
        year: s.year,
        backlogs: s.backlogs,
      })),
    });
  },
);

// ── PUT /students/academics ──────────────────────────────────────────────────
router.put(
  "/students/academics",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const { cgpa, backlogs, semesters } = req.body;

    const [existing] = await db
      .select()
      .from(studentProfilesTable)
      .where(eq(studentProfilesTable.userId, uid));
    if (existing) {
      await db
        .update(studentProfilesTable)
        .set({ cgpa: String(cgpa), backlogs })
        .where(eq(studentProfilesTable.userId, uid));
    } else {
      await db
        .insert(studentProfilesTable)
        .values({ userId: uid, cgpa: String(cgpa), backlogs });
    }

    if (Array.isArray(semesters) && semesters.length > 0) {
      await db
        .delete(semesterRecordsTable)
        .where(eq(semesterRecordsTable.userId, uid));
      await db.insert(semesterRecordsTable).values(
        semesters.map(
          (s: {
            semester: number;
            sgpa: number;
            year: string;
            backlogs?: number;
          }) => ({
            userId: uid,
            semester: s.semester,
            sgpa: String(s.sgpa),
            year: s.year,
            backlogs: s.backlogs ?? 0,
          }),
        ),
      );
    }

    const allSemesters = await db
      .select()
      .from(semesterRecordsTable)
      .where(eq(semesterRecordsTable.userId, uid))
      .orderBy(semesterRecordsTable.semester);
    res.json({
      cgpa: cgpa ?? 0,
      backlogs: backlogs ?? 0,
      semesters: allSemesters.map((s) => ({
        id: s.id,
        semester: s.semester,
        sgpa: parseFloat(s.sgpa),
        year: s.year,
        backlogs: s.backlogs,
      })),
    });
  },
);

// ── Skills ───────────────────────────────────────────────────────────────────
router.get(
  "/students/skills",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const skills = await db
      .select()
      .from(skillsTable)
      .where(eq(skillsTable.userId, req.user!.userId));
    res.json(skills);
  },
);

router.post(
  "/students/skills",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const parsedBody = AddSkillBody.safeParse(req.body);
    if (!parsedBody.success) {
      sendApiError(req, res, 422, "VALIDATION_FAILED", "Enter a valid skill name, category, and proficiency level.");
      return;
    }
    const name = parsedBody.data.name.trim().replace(/\s+/g, " ");
    const level = parsedBody.data.level;
    const category = parsedBody.data.category.trim();
    if (!name || !category || name.length > 80 || category.length > 80 ||
        !["beginner", "intermediate", "advanced"].includes(level)) {
      sendApiError(req, res, 422, "VALIDATION_FAILED", "Enter a valid skill name, category, and proficiency level.");
      return;
    }
    let skill: typeof skillsTable.$inferSelect | undefined;
    let duplicate = false;
    await db.transaction(async (tx) => {
      await tx.select({ id: usersTable.id })
        .from(usersTable)
        .where(eq(usersTable.id, req.user!.userId))
        .for("update");
      const existingSkills = await tx
        .select({ name: skillsTable.name })
        .from(skillsTable)
        .where(eq(skillsTable.userId, req.user!.userId));
      if (existingSkills.some((existing) => normalizeSkillName(existing.name) === normalizeSkillName(name))) {
        duplicate = true;
        return;
      }
      [skill] = await tx.insert(skillsTable)
        .values({
          userId: req.user!.userId,
          name,
          level,
          category,
          source: "STUDENT_PROVIDED",
          verificationStatus: "STUDENT_CONFIRMED",
        })
        .returning();
    });
    if (duplicate) {
      sendApiError(req, res, 409, "DUPLICATE_RECORD", "This skill already exists in your portfolio.");
      return;
    }
    res.status(201).json(skill);
  },
);

router.get(
  "/students/skills/suggestions",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const suggestions = await db
      .select()
      .from(skillSuggestionsTable)
      .where(and(
        eq(skillSuggestionsTable.userId, req.user!.userId),
        eq(skillSuggestionsTable.status, "PENDING"),
      ))
      .orderBy(skillSuggestionsTable.createdAt);
    res.json(suggestions);
  },
);

router.post(
  "/students/skills/suggestions/refresh",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    await syncSkillSuggestionsForStudent(req.user!.userId);
    const suggestions = await db
      .select()
      .from(skillSuggestionsTable)
      .where(and(
        eq(skillSuggestionsTable.userId, req.user!.userId),
        eq(skillSuggestionsTable.status, "PENDING"),
      ))
      .orderBy(skillSuggestionsTable.createdAt);
    res.json(suggestions);
  },
);

router.post(
  "/students/skills/suggestions/:id/accept",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    const parsedBody = AcceptSkillSuggestionBody.safeParse(req.body);
    if (!Number.isSafeInteger(id) || id <= 0 || !parsedBody.success) {
      sendApiError(req, res, 422, "VALIDATION_FAILED", "Choose a skill name, category, and your proficiency level.");
      return;
    }
    const name = parsedBody.data.name.trim().replace(/\s+/g, " ");
    const category = parsedBody.data.category.trim();
    const level = parsedBody.data.level;
    if (!name || !category) {
      sendApiError(req, res, 422, "VALIDATION_FAILED", "Choose a skill name, category, and your proficiency level.");
      return;
    }

    let createdSkill: typeof skillsTable.$inferSelect | undefined;
    let duplicate = false;
    let missing = false;
    await db.transaction(async (tx) => {
      await tx.select({ id: usersTable.id })
        .from(usersTable)
        .where(eq(usersTable.id, req.user!.userId))
        .for("update");

      const [suggestion] = await tx
        .select()
        .from(skillSuggestionsTable)
        .where(and(
          eq(skillSuggestionsTable.id, id),
          eq(skillSuggestionsTable.userId, req.user!.userId),
        ))
        .for("update");
      if (!suggestion) {
        missing = true;
        return;
      }
      if (suggestion.status !== "PENDING") return;

      const currentSkills = await tx
        .select({ name: skillsTable.name })
        .from(skillsTable)
        .where(eq(skillsTable.userId, req.user!.userId));
      if (currentSkills.some((skill) => normalizeSkillName(skill.name) === normalizeSkillName(name))) {
        duplicate = true;
        return;
      }

      const evidence = Array.isArray(suggestion.evidence) ? suggestion.evidence : [];
      const firstEvidence = evidence.find(isSuggestionEvidence);
      [createdSkill] = await tx.insert(skillsTable).values({
        userId: req.user!.userId,
        name,
        category,
        level,
        source: firstEvidence?.source ?? "STUDENT_PROVIDED",
        sourceReference: firstEvidence?.sourceReference ?? null,
        verificationStatus: "STUDENT_CONFIRMED",
      }).returning();
      await tx.update(skillSuggestionsTable)
        .set({ name, category, status: "ACCEPTED", updatedAt: new Date() })
        .where(eq(skillSuggestionsTable.id, suggestion.id));
    });

    if (missing) {
      sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "This skill suggestion is no longer available.");
      return;
    }
    if (duplicate) {
      sendApiError(req, res, 409, "DUPLICATE_RECORD", "This skill already exists in your portfolio.");
      return;
    }
    if (!createdSkill) {
      sendApiError(req, res, 409, "INVALID_REQUEST", "This skill suggestion has already been reviewed.");
      return;
    }
    res.status(201).json(createdSkill);
  },
);

router.post(
  "/students/skills/suggestions/:id/reject",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      sendApiError(req, res, 422, "VALIDATION_FAILED", "Choose a valid skill suggestion.");
      return;
    }
    const [suggestion] = await db.update(skillSuggestionsTable)
      .set({ status: "REJECTED", updatedAt: new Date() })
      .where(and(
        eq(skillSuggestionsTable.id, id),
        eq(skillSuggestionsTable.userId, req.user!.userId),
        eq(skillSuggestionsTable.status, "PENDING"),
      ))
      .returning();
    if (!suggestion) {
      sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "This skill suggestion is no longer available.");
      return;
    }
    res.json(suggestion);
  },
);

router.delete(
  "/students/skills/:id",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = parseInt(req.params.id as string);
    await db
      .delete(skillsTable)
      .where(
        and(eq(skillsTable.id, id), eq(skillsTable.userId, req.user!.userId)),
      );
    res.sendStatus(204);
  },
);

// ── Projects ─────────────────────────────────────────────────────────────────
router.get(
  "/students/projects",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const projects = await db
      .select()
      .from(projectsTable)
      .where(eq(projectsTable.userId, req.user!.userId));
    res.json(projects.map((p) => ({ ...p, techStack: p.techStack ?? [] })));
  },
);

router.post(
  "/students/projects",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const {
      title,
      description,
      techStack,
      githubUrl,
      liveUrl,
      startDate,
      endDate,
    } = req.body;
    if (!title) {
      sendApiError(req, res, 400, "INVALID_REQUEST", "Project title is required.", { title: ["Enter a project title."] });
      return;
    }
    const [project] = await db
      .insert(projectsTable)
      .values({
        userId: req.user!.userId,
        title,
        description,
        techStack: techStack ?? [],
        githubUrl,
        liveUrl,
        startDate,
        endDate,
      })
      .returning();
    await syncSkillSuggestionsForStudent(req.user!.userId);
    res.status(201).json({ ...project, techStack: project.techStack ?? [] });
  },
);

router.patch(
  "/students/projects/:id",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = parseInt(req.params.id as string);
    const [project] = await db
      .update(projectsTable)
      .set(req.body)
      .where(
        and(
          eq(projectsTable.id, id),
          eq(projectsTable.userId, req.user!.userId),
        ),
      )
      .returning();
    if (!project) {
      sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "The requested project could not be found.");
      return;
    }
    await syncSkillSuggestionsForStudent(req.user!.userId);
    res.json({ ...project, techStack: project.techStack ?? [] });
  },
);

router.delete(
  "/students/projects/:id",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = parseInt(req.params.id as string);
    await db
      .delete(projectsTable)
      .where(
        and(
          eq(projectsTable.id, id),
          eq(projectsTable.userId, req.user!.userId),
        ),
      );
    res.sendStatus(204);
  },
);

// ── Internships ──────────────────────────────────────────────────────────────
router.get(
  "/students/internships",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const rows = await db
      .select()
      .from(internshipsTable)
      .where(eq(internshipsTable.userId, req.user!.userId));
    res.json(
      rows.map((i) => ({
        ...i,
        stipend: i.stipend ? parseFloat(i.stipend) : null,
      })),
    );
  },
);

router.post(
  "/students/internships",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const {
      company,
      role,
      description,
      startDate,
      endDate,
      stipend,
      location,
    } = req.body;
    if (!company || !role) {
      sendApiError(req, res, 400, "INVALID_REQUEST", "Internship company and role are required.");
      return;
    }
    const [intern] = await db
      .insert(internshipsTable)
      .values({
        userId: req.user!.userId,
        company,
        role,
        description,
        startDate,
        endDate,
        stipend: stipend != null ? String(stipend) : null,
        location,
      })
      .returning();
    res
      .status(201)
      .json({
        ...intern,
        stipend: intern.stipend ? parseFloat(intern.stipend) : null,
      });
  },
);

router.patch(
  "/students/internships/:id",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = parseInt(req.params.id as string);
    const body = {
      ...req.body,
      stipend: req.body.stipend != null ? String(req.body.stipend) : undefined,
    };
    const [intern] = await db
      .update(internshipsTable)
      .set(body)
      .where(
        and(
          eq(internshipsTable.id, id),
          eq(internshipsTable.userId, req.user!.userId),
        ),
      )
      .returning();
    if (!intern) {
      sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "The requested internship could not be found.");
      return;
    }
    res.json({
      ...intern,
      stipend: intern.stipend ? parseFloat(intern.stipend) : null,
    });
  },
);

router.delete(
  "/students/internships/:id",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = parseInt(req.params.id as string);
    await db
      .delete(internshipsTable)
      .where(
        and(
          eq(internshipsTable.id, id),
          eq(internshipsTable.userId, req.user!.userId),
        ),
      );
    res.sendStatus(204);
  },
);

// ── Certifications ───────────────────────────────────────────────────────────
router.get(
  "/students/certifications",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    res.json(
      await db
        .select()
        .from(certificationsTable)
        .where(eq(certificationsTable.userId, req.user!.userId)),
    );
  },
);

router.post(
  "/students/certifications",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const { name, issuer, issueDate, expiryDate, credentialUrl, credentialId } =
      req.body;
    if (!name || !issuer) {
      sendApiError(req, res, 400, "INVALID_REQUEST", "Certification name and issuer are required.");
      return;
    }
    const [cert] = await db
      .insert(certificationsTable)
      .values({
        userId: req.user!.userId,
        name,
        issuer,
        issueDate,
        expiryDate,
        credentialUrl,
        credentialId,
      })
      .returning();
    res.status(201).json(cert);
  },
);

router.delete(
  "/students/certifications/:id",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const id = parseInt(req.params.id as string);
    await db
      .delete(certificationsTable)
      .where(
        and(
          eq(certificationsTable.id, id),
          eq(certificationsTable.userId, req.user!.userId),
        ),
      );
    res.sendStatus(204);
  },
);

// ── Coding Profiles ──────────────────────────────────────────────────────────
router.get(
  "/students/coding-profiles",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const [row] = await db
      .select()
      .from(codingProfilesTable)
      .where(eq(codingProfilesTable.userId, req.user!.userId));
    if (!row) {
      res.json({
        githubUsername: null,
        githubUrl: null,
        leetcodeUsername: null,
        leetcodeUrl: null,
        leetcodeSolved: null,
        hackerrankUsername: null,
        hackerrankUrl: null,
        hackerrankBadges: null,
        codeforcesUsername: null,
        codeforcesUrl: null,
        codeforcesRating: null,
        duolingoUsername: null,
        duolingoUrl: null,
        syncData: defaultCodingProfileSyncData(),
      });
      return;
    }
    res.json({
      githubUsername: row.githubUsername,
      githubUrl: row.githubUsername ? normalizeProfileUrl("github", row.githubUsername, row.githubUrl) : null,
      leetcodeUsername: row.leetcodeUsername,
      leetcodeUrl: row.leetcodeUsername ? normalizeProfileUrl("leetcode", row.leetcodeUsername, row.leetcodeUrl) : null,
      leetcodeSolved: syncedStat((row.syncData as CodingProfileSyncData) ?? {}, "leetcode", "problemsSolved"),
      hackerrankUsername: row.hackerrankUsername,
      hackerrankUrl: row.hackerrankUsername ? normalizeProfileUrl("hackerrank", row.hackerrankUsername, row.hackerrankUrl) : null,
      hackerrankBadges: syncedStat((row.syncData as CodingProfileSyncData) ?? {}, "hackerrank", "badges"),
      codeforcesUsername: row.codeforcesUsername,
      codeforcesUrl: row.codeforcesUsername ? normalizeProfileUrl("codeforces", row.codeforcesUsername, row.codeforcesUrl) : null,
      codeforcesRating: syncedStat((row.syncData as CodingProfileSyncData) ?? {}, "codeforces", "rating"),
      duolingoUsername: row.duolingoUsername,
      duolingoUrl: row.duolingoUsername ? normalizeProfileUrl("duolingo", row.duolingoUsername, row.duolingoUrl) : null,
      syncData: codingProfileSyncData(row),
    });
  },
);

router.put(
  "/students/coding-profiles",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const body = req.body as Record<string, unknown>;
    const allowedStrings = [
      "githubUsername", "githubUrl", "leetcodeUsername", "leetcodeUrl",
      "hackerrankUsername", "hackerrankUrl", "codeforcesUsername", "codeforcesUrl",
      "duolingoUsername", "duolingoUrl",
    ];
    const updates: Record<string, string | null> = {};
    for (const key of allowedStrings) {
      if (key in body) {
        updates[key] = typeof body[key] === "string" && body[key].trim()
          ? body[key].trim()
          : null;
      }
    }

    const [existing] = await db
      .select()
      .from(codingProfilesTable)
      .where(eq(codingProfilesTable.userId, uid));
    const urlFields = [
      ["github", "githubUsername", "githubUrl"],
      ["leetcode", "leetcodeUsername", "leetcodeUrl"],
      ["hackerrank", "hackerrankUsername", "hackerrankUrl"],
      ["codeforces", "codeforcesUsername", "codeforcesUrl"],
      ["duolingo", "duolingoUsername", "duolingoUrl"],
    ] as const;
    for (const [platform, usernameKey, urlKey] of urlFields) {
      const username = Object.prototype.hasOwnProperty.call(updates, usernameKey)
        ? updates[usernameKey]
        : existing?.[usernameKey] ?? null;
      const submittedUrl = Object.prototype.hasOwnProperty.call(updates, urlKey)
        ? updates[urlKey]
        : existing?.[urlKey] ?? null;
      if (!username) {
        if (submittedUrl) {
          sendApiError(req, res, 422, "VALIDATION_FAILED", `Enter a ${platform} username before adding its profile URL.`, { [urlKey]: ["A username is required for this profile URL."] });
          return;
        }
        if (Object.prototype.hasOwnProperty.call(updates, urlKey)) updates[urlKey] = null;
        continue;
      }
      if (!isValidPlatformUsername(platform, username)) {
        sendApiError(req, res, 422, "VALIDATION_FAILED", `Enter a valid ${platform} username.`, { [usernameKey]: ["Enter a valid username."] });
        return;
      }
      const normalizedUrl = normalizeProfileUrl(platform, username, submittedUrl);
      if (!normalizedUrl) {
        sendApiError(req, res, 422, "VALIDATION_FAILED", `The ${platform} profile URL must match the username and use the official HTTPS address.`, { [urlKey]: ["Enter the matching profile URL using HTTPS."] });
        return;
      }
      updates[urlKey] = normalizedUrl;
    }

    const previousSync = { ...defaultCodingProfileSyncData(), ...((existing?.syncData as CodingProfileSyncData) ?? {}) };
    const nextSync: CodingProfileSyncData = { ...previousSync };
    const linkReset = (platform: keyof CodingProfileSyncData, usernameKey: string, urlKey: string) => {
      const nextUsername = Object.prototype.hasOwnProperty.call(updates, usernameKey)
        ? updates[usernameKey]
        : (existing?.[usernameKey as keyof typeof existing] as string | null);
      const nextUrl = Object.prototype.hasOwnProperty.call(updates, urlKey)
        ? updates[urlKey]
        : (existing?.[urlKey as keyof typeof existing] as string | null);
      if (existing?.[usernameKey as keyof typeof existing] !== nextUsername) {
        nextSync[platform] = nextUsername
          ? pendingPlatform(
              platform === "github" ? "GitHub username/profile" :
              platform === "leetcode" ? "LeetCode unofficial public GraphQL" :
              platform === "codeforces" ? "Codeforces Public API" :
              platform === "hackerrank" ? "HackerRank integration" :
              "Duolingo integration",
            )
          : notLinkedPlatform();
      } else if (existing?.[urlKey as keyof typeof existing] !== nextUrl && nextUsername) {
        nextSync[platform] = pendingPlatform(
          platform === "github" ? "GitHub Official OAuth and REST API" :
          platform === "leetcode" ? "LeetCode unofficial public GraphQL" :
          platform === "codeforces" ? "Codeforces Official Public API" :
          platform === "hackerrank" ? "HackerRank integration" :
          "Duolingo integration",
        );
      }
    };
    linkReset("github", "githubUsername", "githubUrl");
    linkReset("leetcode", "leetcodeUsername", "leetcodeUrl");
    linkReset("hackerrank", "hackerrankUsername", "hackerrankUrl");
    linkReset("codeforces", "codeforcesUsername", "codeforcesUrl");
    linkReset("duolingo", "duolingoUsername", "duolingoUrl");

    const dbUpdates: Record<string, string | null | CodingProfileSyncData> = {
      ...updates,
      syncData: nextSync,
    };
    const githubUsernameChanged = existing &&
      Object.prototype.hasOwnProperty.call(updates, "githubUsername") &&
      existing.githubUsername !== updates.githubUsername;
    if (githubUsernameChanged && existing.githubAccessTokenEncrypted) {
      const revocationStatus = await revokeGitHubToken(existing.githubAccessTokenEncrypted);
      dbUpdates.githubAccessTokenEncrypted = null;
      if (revocationStatus === "FAILED" && nextSync.github) {
        nextSync.github = {
          ...nextSync.github,
          error: "The prior GitHub authorization was removed locally, but provider revocation failed.",
        };
      }
    }
    let row;
    if (existing) {
      [row] = await db
        .update(codingProfilesTable)
        .set(dbUpdates)
        .where(eq(codingProfilesTable.userId, uid))
        .returning();
    } else {
      [row] = await db
        .insert(codingProfilesTable)
        .values({ userId: uid, ...dbUpdates })
        .returning();
    }
    res.json({
      githubUsername: row.githubUsername,
      githubUrl: row.githubUsername ? normalizeProfileUrl("github", row.githubUsername, row.githubUrl) : null,
      leetcodeUsername: row.leetcodeUsername,
      leetcodeUrl: row.leetcodeUsername ? normalizeProfileUrl("leetcode", row.leetcodeUsername, row.leetcodeUrl) : null,
      leetcodeSolved: syncedStat((row.syncData as CodingProfileSyncData) ?? {}, "leetcode", "problemsSolved"),
      hackerrankUsername: row.hackerrankUsername,
      hackerrankUrl: row.hackerrankUsername ? normalizeProfileUrl("hackerrank", row.hackerrankUsername, row.hackerrankUrl) : null,
      hackerrankBadges: syncedStat((row.syncData as CodingProfileSyncData) ?? {}, "hackerrank", "badges"),
      codeforcesUsername: row.codeforcesUsername,
      codeforcesUrl: row.codeforcesUsername ? normalizeProfileUrl("codeforces", row.codeforcesUsername, row.codeforcesUrl) : null,
      codeforcesRating: syncedStat((row.syncData as CodingProfileSyncData) ?? {}, "codeforces", "rating"),
      duolingoUsername: row.duolingoUsername,
      duolingoUrl: row.duolingoUsername ? normalizeProfileUrl("duolingo", row.duolingoUsername, row.duolingoUrl) : null,
      syncData: (row.syncData as CodingProfileSyncData) ?? {},
    });
  },
);

router.post(
  "/students/coding-profiles/:platform/refresh",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const platform = req.params.platform as string;
    if (!["github", "leetcode", "hackerrank", "codeforces", "duolingo"].includes(platform)) {
      sendApiError(req, res, 400, "INVALID_REQUEST", "Choose a supported coding profile platform.");
      return;
    }
    const [existing] = await db.select().from(codingProfilesTable).where(eq(codingProfilesTable.userId, uid));
    if (!existing) {
      sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "The requested profile link could not be found.");
      return;
    }

    const usernameKey = platform === "github" ? "githubUsername"
      : platform === "leetcode" ? "leetcodeUsername"
      : platform === "hackerrank" ? "hackerrankUsername"
      : platform === "codeforces" ? "codeforcesUsername"
      : "duolingoUsername";
    const username = existing[usernameKey as keyof typeof existing] as string | null;
    if (!username) {
      sendApiError(req, res, 400, "INVALID_REQUEST", "Link this profile before refreshing it.");
      return;
    }

    const syncData = { ...defaultCodingProfileSyncData(), ...((existing.syncData as CodingProfileSyncData) ?? {}) };
    const previous = syncData[platform as keyof CodingProfileSyncData];
    const age = previous?.lastSyncStatus === "SUCCESS" && previous.lastSyncedAt
      ? Date.now() - new Date(previous.lastSyncedAt).getTime()
      : Number.POSITIVE_INFINITY;
    let refreshed: PlatformSync;
    if (age < 10 * 60 * 1000) {
      refreshed = previous!;
    } else if (platform === "github") {
      refreshed = await syncGitHub(username, existing.githubAccessTokenEncrypted);
    } else if (platform === "leetcode") {
      refreshed = await syncLeetCode(username);
    } else if (platform === "codeforces") {
      refreshed = await syncCodeforces(username);
    } else if (platform === "hackerrank") {
      refreshed = integrationUnavailable("HackerRank officially supported student API");
    } else {
      refreshed = integrationUnavailable("Duolingo authorized integration");
    }

    const safeRefreshed = refreshed.lastSyncStatus === "SUCCESS"
      ? refreshed
      : {
        ...refreshed,
        accountExists: refreshed.verificationStatus === "PROFILE_NOT_FOUND"
          ? false
          : previous?.accountExists ?? refreshed.accountExists,
        ownershipVerified: refreshed.verificationStatus === "PROFILE_NOT_FOUND"
          ? false
          : previous?.ownershipVerified ?? false,
        verifiedAt: refreshed.verificationStatus === "PROFILE_NOT_FOUND"
          ? null
          : previous?.verifiedAt ?? null,
        lastSyncedAt: previous?.lastSyncedAt ?? null,
        stats: previous?.stats ?? {},
      };
    const nextSync = { ...syncData, [platform]: safeRefreshed };
    const [row] = await db.update(codingProfilesTable)
      .set({ syncData: nextSync })
      .where(eq(codingProfilesTable.userId, uid))
      .returning();
    if (platform === "github" && safeRefreshed.lastSyncStatus === "SUCCESS") {
      await syncSkillSuggestionsForStudent(uid);
    }
    res.json({
      platform,
      sync: safeRefreshed,
      profile: {
        githubUsername: row.githubUsername,
        githubUrl: row.githubUrl,
        leetcodeUsername: row.leetcodeUsername,
        leetcodeUrl: row.leetcodeUrl,
        hackerrankUsername: row.hackerrankUsername,
        hackerrankUrl: row.hackerrankUrl,
        codeforcesUsername: row.codeforcesUsername,
        codeforcesUrl: row.codeforcesUrl,
        duolingoUsername: row.duolingoUsername,
        syncData: nextSync,
      },
    });
  },
);

router.delete(
  "/students/coding-profiles/:platform",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const platform = req.params.platform as string;
    if (!["github", "leetcode", "hackerrank", "codeforces", "duolingo"].includes(platform)) {
      sendApiError(req, res, 400, "INVALID_REQUEST", "Choose a supported coding profile platform.");
      return;
    }
    const uid = req.user!.userId;
    const [existing] = await db.select().from(codingProfilesTable).where(eq(codingProfilesTable.userId, uid));
    if (!existing) {
      res.json({ revocationStatus: "NOT_REQUIRED" });
      return;
    }
    const revocationStatus = platform === "github"
      ? await revokeGitHubToken(existing.githubAccessTokenEncrypted)
      : "NOT_REQUIRED";
    const updates: Record<string, unknown> = {};
    if (platform === "github") Object.assign(updates, { githubUsername: null, githubUrl: null, githubAccessTokenEncrypted: null });
    if (platform === "leetcode") Object.assign(updates, { leetcodeUsername: null, leetcodeUrl: null, leetcodeSolved: null });
    if (platform === "hackerrank") Object.assign(updates, { hackerrankUsername: null, hackerrankUrl: null, hackerrankBadges: null });
    if (platform === "codeforces") Object.assign(updates, { codeforcesUsername: null, codeforcesUrl: null, codeforcesRating: null });
    if (platform === "duolingo") Object.assign(updates, { duolingoUsername: null, duolingoUrl: null });
    const syncData = { ...defaultCodingProfileSyncData(), ...((existing.syncData as CodingProfileSyncData) ?? {}) };
    syncData[platform as keyof CodingProfileSyncData] = notLinkedPlatform();
    updates.syncData = syncData;
    await db.update(codingProfilesTable).set(updates).where(eq(codingProfilesTable.userId, uid));
    res.json({ revocationStatus });
  },
);

router.post(
  "/students/coding-profiles/github/oauth/start",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const clientId = process.env.GITHUB_CLIENT_ID?.trim();
    const redirectUri = process.env.GITHUB_OAUTH_REDIRECT_URI?.trim();
    const encryptionKey = process.env.INTEGRATION_ENCRYPTION_KEY;
    if (!clientId || !redirectUri || !process.env.GITHUB_CLIENT_SECRET?.trim() || !encryptionKey || encryptionKey.length < 32) {
      sendApiError(req, res, 503, "GITHUB_OAUTH_UNAVAILABLE", "GitHub sign-in is currently unavailable. Please try again later.");
      return;
    }
    const state = jwt.sign(
      { userId: req.user!.userId, purpose: "github-coding-profile" },
      process.env.SESSION_SECRET!,
      { expiresIn: "10m" },
    );
    const url = `https://github.com/login/oauth/authorize?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "read:user",
      state,
    }).toString()}`;
    res.json({ url });
  },
);

router.get(
  "/students/coding-profiles/github/oauth/callback",
  async (req, res): Promise<void> => {
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const basePath = (process.env.BASE_PATH || "").replace(/\/+$/, "");
    const frontendPath = `${basePath}/student/coding-profiles`;
    try {
      const payload = jwt.verify(state, process.env.SESSION_SECRET!) as { userId?: number; purpose?: string };
      if (!payload.userId || payload.purpose !== "github-coding-profile" || !code) {
        res.redirect(`${frontendPath}?github=failed`);
        return;
      }
      const clientId = process.env.GITHUB_CLIENT_ID?.trim();
      const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
      if (!clientId || !clientSecret) {
        res.redirect(`${frontendPath}?github=failed`);
        return;
      }
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
        signal: AbortSignal.timeout(8000),
      });
      const tokenBody = await tokenResponse.json() as { access_token?: string; error?: string };
      if (!tokenBody.access_token) {
        res.redirect(`${frontendPath}?github=failed`);
        return;
      }
      const userResponse = await fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${tokenBody.access_token}`, Accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!userResponse.ok) {
        res.redirect(`${frontendPath}?github=failed`);
        return;
      }
      const user = await userResponse.json() as { login?: string };
      if (!user.login) {
        res.redirect(`${frontendPath}?github=failed`);
        return;
      }
      const [existing] = await db.select().from(codingProfilesTable).where(eq(codingProfilesTable.userId, payload.userId));
      if (!existing?.githubUsername) {
        res.redirect(`${frontendPath}?github=failed`);
        return;
      }
      if (existing.githubUsername.toLowerCase() !== user.login.toLowerCase()) {
        const previousSync = (existing.syncData as CodingProfileSyncData) ?? {};
        await db.update(codingProfilesTable).set({
          syncData: {
            ...previousSync,
            github: {
              ...failedPlatform("GitHub Official OAuth", "This GitHub account does not match the connected identity.", "VERIFICATION_FAILED"),
              accountExists: true,
              stats: previousSync.github?.stats ?? {},
              lastSyncedAt: previousSync.github?.lastSyncedAt ?? null,
            },
          },
        }).where(eq(codingProfilesTable.userId, payload.userId));
        res.redirect(`${frontendPath}?github=failed&reason=username-mismatch`);
        return;
      }
      const verifiedProfileUrl = normalizeProfileUrl("github", existing.githubUsername, existing.githubUrl);
      if (!verifiedProfileUrl) {
        res.redirect(`${frontendPath}?github=failed&reason=invalid-profile-url`);
        return;
      }
      const refreshed = await syncGitHub(existing.githubUsername, encryptSecret(tokenBody.access_token));
      const syncData = { ...(existing.syncData as CodingProfileSyncData), github: refreshed };
      const encryptedToken = encryptSecret(tokenBody.access_token);
      await db.update(codingProfilesTable)
        .set({
          githubAccessTokenEncrypted: encryptedToken,
          githubUrl: verifiedProfileUrl,
          syncData,
        })
        .where(eq(codingProfilesTable.userId, payload.userId));
      res.redirect(`${frontendPath}?github=verified`);
    } catch {
      res.redirect(`${frontendPath}?github=failed`);
    }
  },
);

// ── AI Analysis ──────────────────────────────────────────────────────────────
router.get(
  "/students/ai-analysis",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const [analysis] = await db
      .select()
      .from(aiAnalysesTable)
      .where(eq(aiAnalysesTable.userId, uid))
      .orderBy(sql`${aiAnalysesTable.analysisDate} DESC`)
      .limit(1);

    if (!analysis) {
      // Auto-generate on first request
      return runAnalysis(uid, res);
    }

    res.json({
      readinessScore: parseFloat(analysis.readinessScore),
      resumeScore: parseFloat(analysis.resumeScore),
      skillGaps: analysis.skillGaps as unknown[],
      recommendations: analysis.recommendations as unknown[],
      strengths: analysis.strengths ?? [],
      weaknesses: analysis.weaknesses ?? [],
      analysisDate: analysis.analysisDate?.toISOString(),
    });
  },
);

router.post(
  "/students/ai-analysis",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    await runAnalysis(req.user!.userId, res);
  },
);

async function runAnalysis(uid: number, res: any): Promise<void> {
  const [[profile], skills, projects, certs, internships, [coding]] =
    await Promise.all([
      db
        .select()
        .from(studentProfilesTable)
        .where(eq(studentProfilesTable.userId, uid)),
      db.select().from(skillsTable).where(eq(skillsTable.userId, uid)),
      db.select().from(projectsTable).where(eq(projectsTable.userId, uid)),
      db
        .select()
        .from(certificationsTable)
        .where(eq(certificationsTable.userId, uid)),
      db
        .select()
        .from(internshipsTable)
        .where(eq(internshipsTable.userId, uid)),
      db
        .select()
        .from(codingProfilesTable)
        .where(eq(codingProfilesTable.userId, uid)),
    ]);

  const result = computeAIAnalysis({
    cgpa: profile?.cgpa ? parseFloat(profile.cgpa) : 0,
    backlogs: profile?.backlogs ?? 0,
    skills,
    projectCount: projects.length,
    certCount: certs.length,
    internCount: internships.length,
    codingProfile: coding ? {
      syncData: (coding.syncData as CodingProfileSyncData) ?? null,
    } : null,
    hasResume: !!profile?.resumeUrl || !!profile?.resumeText,
  });

  await db.insert(aiAnalysesTable).values({
    userId: uid,
    readinessScore: String(result.readinessScore),
    resumeScore: String(result.resumeScore),
    skillGaps: result.skillGaps,
    recommendations: result.recommendations,
    strengths: result.strengths,
    weaknesses: result.weaknesses,
  });

  res.json(result);
}

// ── Company Eligibility ──────────────────────────────────────────────────────
router.get(
  "/students/eligibility",
  requireAuth,
  requireRole("student"),
  async (req, res): Promise<void> => {
    const uid = req.user!.userId;
    const [[profile], skills, companies] = await Promise.all([
      db
        .select()
        .from(studentProfilesTable)
        .where(eq(studentProfilesTable.userId, uid)),
      db.select().from(skillsTable).where(eq(skillsTable.userId, uid)),
      db.select().from(companiesTable),
    ]);

    const cgpa = profile?.cgpa ? parseFloat(profile.cgpa) : 0;
    const backlogs = profile?.backlogs ?? 0;
    const skillNames = skills.map((s) => s.name.toLowerCase());

    const result = companies.map((c) => {
      const reasons: string[] = [];
      const missing: string[] = [];
      const eligible =
        cgpa >= parseFloat(c.minCGPARequired) && backlogs <= c.maxBacklogs;

      if (cgpa >= parseFloat(c.minCGPARequired))
        reasons.push(`CGPA ${cgpa} meets minimum ${c.minCGPARequired}`);
      else missing.push(`CGPA below ${c.minCGPARequired} (yours: ${cgpa})`);

      if (backlogs <= c.maxBacklogs) reasons.push("Backlog count within limit");
      else
        missing.push(`${backlogs} backlogs exceed limit of ${c.maxBacklogs}`);

      const reqSkills = c.requiredSkills ?? [];
      const matchedSkills = reqSkills.filter((rs) =>
        skillNames.some((sn) => sn.includes(rs.toLowerCase())),
      );
      const missingSkills = reqSkills.filter(
        (rs) => !skillNames.some((sn) => sn.includes(rs.toLowerCase())),
      );
      if (matchedSkills.length > 0)
        reasons.push(`Skills matched: ${matchedSkills.join(", ")}`);
      missingSkills.forEach((ms) => missing.push(`Missing skill: ${ms}`));

      const matchScore = Math.round(
        (reasons.length / Math.max(reasons.length + missing.length, 1)) * 100,
      );

      return {
        company: {
          ...c,
          minCGPA: c.minCGPARequired ? parseFloat(c.minCGPARequired) : null,
          minCGPARequired: parseFloat(c.minCGPARequired),
          packageMin: c.packageMin ? parseFloat(c.packageMin) : null,
          packageMax: c.packageMax ? parseFloat(c.packageMax) : null,
          requiredSkills: c.requiredSkills ?? [],
          eligibleDepartments: c.eligibleDepartments ?? [],
        },
        eligible,
        matchScore,
        reasons,
        missingCriteria: missing,
      };
    });

    res.json(result.sort((a, b) => b.matchScore - a.matchScore));
  },
);

export default router;
