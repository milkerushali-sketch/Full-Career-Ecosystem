// Gemini enhancement layer for the resume features.
// This module owns prompts, response validation, and fallback behavior so the
// route module stays focused on authentication, persistence, and HTTP.

import { generateGeminiJson } from "./geminiClient";
import { analyzeResumeUpload, type ResumeUploadAnalysis } from "./resumeMatch";
import {
  buildResume,
  type BuildResumeInput,
  type GeneratedResume,
} from "./resumeBuilder";

function strings(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return result.length === value.length ? result : null;
}

function applyResumeResponse(base: GeneratedResume, value: Partial<GeneratedResume>): GeneratedResume {
  return {
    ...base,
    ...(strings(value.atsTips) ? { atsTips: strings(value.atsTips)! } : {}),
    generatedBy: "Gemini",
  };
}

export async function buildResumeWithGemini(input: BuildResumeInput): Promise<GeneratedResume> {
  const base = buildResume(input);
  const prompt = `You are an ATS resume reviewer. Suggest concise improvements based only on the student's actual profile data below.
Do not write or alter resume content. Do not claim experience, results, grades, skills, certifications, or achievements that are not present.
Return ONLY valid JSON with exactly one key: {"atsTips":["string"]}.

Student profile:
${JSON.stringify(input)}`;

  const generated = await generateGeminiJson<Partial<GeneratedResume>>(prompt);
  return generated ? applyResumeResponse(base, generated) : { ...base, generatedBy: "Rule-based fallback" };
}

export async function analyzeResumeWithGemini(
  input: {
    resumeText: string;
    targetCompanyName?: string | null;
    targetRequiredSkills?: string[];
    studentSkills: string[];
  },
  fallback: ResumeUploadAnalysis,
): Promise<ResumeUploadAnalysis> {
  const target = input.targetCompanyName
    ? `Target company: ${input.targetCompanyName}
Required skills from the company's placement profile: ${JSON.stringify(input.targetRequiredSkills ?? [])}`
    : "No target company was selected. Evaluate against general software placement ATS expectations.";

  const prompt = `You are an ATS resume reviewer. Analyze the extracted resume text below.
${target}
Do not claim a skill is present unless it appears in the resume text. Give actionable,
truthful recommendations and do not invent job requirements beyond the supplied list.

Return ONLY valid JSON with exactly these keys:
{
  "atsScore": number from 0 to 100,
  "formattingScore": number from 0 to 100,
  "keywordScore": number from 0 to 100,
  "matchedKeywords": ["strings"],
  "missingKeywords": ["strings"],
  "formattingIssues": ["strings"],
  "recommendations": ["strings"]
}

Student profile skills (context only):
${JSON.stringify(input.studentSkills)}

Extracted resume text:
${input.resumeText.slice(0, 30_000)}`;

  const generated = await generateGeminiJson<Partial<ResumeUploadAnalysis>>(prompt);
  if (!generated) return { ...fallback, analyzedBy: "Rule-based fallback" };

  const bounded = (value: unknown, fallbackValue: number) => (
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.min(100, Math.round(value)))
      : fallbackValue
  );
  return {
    ...fallback,
    atsScore: bounded(generated.atsScore, fallback.atsScore),
    formattingScore: bounded(generated.formattingScore, fallback.formattingScore),
    keywordScore: bounded(generated.keywordScore, fallback.keywordScore),
    ...(strings(generated.matchedKeywords) ? { matchedKeywords: strings(generated.matchedKeywords)! } : {}),
    ...(strings(generated.missingKeywords) ? { missingKeywords: strings(generated.missingKeywords)! } : {}),
    ...(strings(generated.formattingIssues) ? { formattingIssues: strings(generated.formattingIssues)! } : {}),
    ...(strings(generated.recommendations) ? { recommendations: strings(generated.recommendations)! } : {}),
    analyzedBy: "Gemini",
  };
}