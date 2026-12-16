// Standalone "AI Resume" feature module — kept separate from students.ts so it
// can be understood, tested, and modified independently of the rest of the
// student routes. Two capabilities:
//   1. POST /students/resume/build   — generate an ATS-friendly resume from profile data
//   2. POST /students/resume/upload  — upload a resume PDF, extract its text, and score
//                                       it against a target company's requirements
import { Router } from "express";
import multer from "multer";
import { db } from "@workspace/db";
import {
  usersTable, studentProfilesTable, semesterRecordsTable, skillsTable,
  projectsTable, internshipsTable, certificationsTable, codingProfilesTable,
  companiesTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { HttpError, sendApiError } from "../lib/httpErrors";
import { extractTextFromPdf } from "../lib/pdfText";
import { analyzeResumeUpload } from "../lib/resumeMatch";
import { analyzeResumeWithGemini, buildResumeWithGemini } from "../lib/resumeAi";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (_req, file, cb) => {
    if (file.mimetype !== "application/pdf") { cb(new HttpError(422, "INVALID_FILE_TYPE", "Please upload a PDF file.")); return; }
    cb(null, true);
  },
});

async function loadFullProfile(uid: number) {
  const [[user], [profile], skills, projects, internships, certifications, semesters, [coding]] = await Promise.all([
    db.select().from(usersTable).where(eq(usersTable.id, uid)),
    db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, uid)),
    db.select().from(skillsTable).where(eq(skillsTable.userId, uid)),
    db.select().from(projectsTable).where(eq(projectsTable.userId, uid)),
    db.select().from(internshipsTable).where(eq(internshipsTable.userId, uid)),
    db.select().from(certificationsTable).where(eq(certificationsTable.userId, uid)),
    db.select().from(semesterRecordsTable).where(eq(semesterRecordsTable.userId, uid)),
    db.select().from(codingProfilesTable).where(eq(codingProfilesTable.userId, uid)),
  ]);
  return { user, profile, skills, projects, internships, certifications, semesters, coding };
}

// ── POST /students/resume/build ──────────────────────────────────────────────
router.post("/students/resume/build", requireAuth, requireRole("student"), async (req, res): Promise<void> => {
  const uid = req.user!.userId;
  const { user, profile, skills, projects, internships, certifications, semesters, coding } = await loadFullProfile(uid);
  if (!user) { sendApiError(req, res, 404, "RESOURCE_NOT_FOUND", "Your account could not be found."); return; }

  const resume = await buildResumeWithGemini({
    name: user.name,
    email: user.email,
    phone: profile?.phone,
    address: profile?.address,
    linkedinUrl: profile?.linkedinUrl,
    bio: profile?.bio,
    rollNo: profile?.rollNo,
    batch: profile?.batch,
    cgpa: profile?.cgpa ? parseFloat(profile.cgpa) : null,
    backlogs: profile?.backlogs ?? 0,
    skills,
    projects,
    internships,
    certifications,
    semesters: semesters.map(s => ({ semester: s.semester, sgpa: parseFloat(s.sgpa), year: s.year })),
    codingProfile: coding ? {
      githubUsername: coding.githubUsername,
      githubUrl: coding.githubUrl,
      leetcodeUsername: coding.leetcodeUsername,
      leetcodeUrl: coding.leetcodeUrl,
      hackerrankUsername: coding.hackerrankUsername,
      hackerrankUrl: coding.hackerrankUrl,
      codeforcesUsername: coding.codeforcesUsername,
      codeforcesUrl: coding.codeforcesUrl,
      duolingoUsername: coding.duolingoUsername,
      duolingoUrl: coding.duolingoUrl,
      syncData: (coding.syncData as Record<string, {
        status: string;
        dataSource: string;
        lastSyncedAt: string | null;
        stats: Record<string, number | string | null>;
        accountExists: boolean | null;
        ownershipVerified: boolean;
        verificationStatus: string;
        verificationMethod: string;
        verifiedAt: string | null;
        lastSyncStatus: string;
      }>) ?? null,
    } : null,
  });

  res.json(resume);
});

// ── POST /students/resume/upload ─────────────────────────────────────────────
router.post("/students/resume/upload", requireAuth, requireRole("student"), upload.single("file"), async (req, res): Promise<void> => {
  const uid = req.user!.userId;
  if (!req.file) { sendApiError(req, res, 400, "INVALID_REQUEST", "Choose a PDF file to upload."); return; }

  let resumeText: string;
  try {
    resumeText = await extractTextFromPdf(req.file.buffer);
  } catch {
    sendApiError(req, res, 422, "INVALID_RESUME_FILE", "We couldn't read this PDF. Upload a valid text-based PDF.");
    return;
  }
  if (!resumeText || resumeText.length < 20) {
    sendApiError(req, res, 422, "INVALID_RESUME_FILE", "This PDF has no readable text. Scanned or image-only resumes cannot be analyzed.");
    return;
  }

  const [skills, [existing]] = await Promise.all([
    db.select().from(skillsTable).where(eq(skillsTable.userId, uid)),
    db.select().from(studentProfilesTable).where(eq(studentProfilesTable.userId, uid)),
  ]);

  let targetCompanyName: string | null = null;
  let targetRequiredSkills: string[] = [];
  const companyId = req.body?.companyId ? parseInt(req.body.companyId) : null;
  if (companyId) {
    const [company] = await db.select().from(companiesTable).where(eq(companiesTable.id, companyId));
    if (company) {
      targetCompanyName = company.name;
      targetRequiredSkills = company.requiredSkills ?? [];
    }
  }

  const fallbackAnalysis = analyzeResumeUpload({
    resumeText,
    studentSkills: skills.map(s => s.name),
    targetCompanyName,
    targetRequiredSkills,
  });
  const analysis = await analyzeResumeWithGemini({
    resumeText,
    studentSkills: skills.map(s => s.name),
    targetCompanyName,
    targetRequiredSkills,
  }, fallbackAnalysis);

  // Persist extracted text so future AI analyses know a resume is on file.
  if (existing) {
    await db.update(studentProfilesTable)
      .set({ resumeText, resumeFileName: req.file.originalname, resumeUploadedAt: new Date() })
      .where(eq(studentProfilesTable.userId, uid));
  } else {
    await db.insert(studentProfilesTable).values({
      userId: uid, resumeText, resumeFileName: req.file.originalname, resumeUploadedAt: new Date(),
    });
  }

  res.json({ fileName: req.file.originalname, ...analysis });
});

export default router;
