export type SkillEvidenceSource = "GITHUB_REPOSITORY_LANGUAGE" | "STUDENT_PROJECT_TECH_STACK";

export interface SkillSuggestionEvidence {
  source: SkillEvidenceSource;
  sourceReference: string | null;
  sourceLabel: string;
}

export interface SkillEvidenceInput {
  name: string;
  category: string;
  source: SkillEvidenceSource;
  sourceReference: string | null;
  sourceLabel: string;
}

const CATEGORY_BY_SKILL: Record<string, string> = {
  angular: "Frameworks & Libraries",
  aws: "Tools",
  c: "Programming Languages",
  "c#": "Programming Languages",
  "c++": "Programming Languages",
  css: "Frontend",
  docker: "Tools",
  dockerfile: "Tools",
  express: "Frameworks & Libraries",
  expressjs: "Frameworks & Libraries",
  go: "Programming Languages",
  html: "Frontend",
  java: "Programming Languages",
  javascript: "Programming Languages",
  kotlin: "Programming Languages",
  mongodb: "Database",
  mysql: "Database",
  nextjs: "Frameworks & Libraries",
  nodejs: "Frameworks & Libraries",
  php: "Programming Languages",
  postgresql: "Database",
  python: "Programming Languages",
  react: "Frameworks & Libraries",
  redis: "Database",
  ruby: "Programming Languages",
  rust: "Programming Languages",
  sass: "Frontend",
  scss: "Frontend",
  shell: "Tools",
  stripe: "Tools",
  svelte: "Frameworks & Libraries",
  sql: "Database",
  swift: "Programming Languages",
  typescript: "Programming Languages",
  vue: "Frameworks & Libraries",
  yaml: "Technical",
};

export function normalizeSkillName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

export function categoryForSkill(name: string, fallback = "Technical"): string {
  const key = normalizeSkillName(name).replace(/[.\s-]+/g, "");
  return CATEGORY_BY_SKILL[key] ?? fallback;
}

export function isSkillEvidence(value: unknown): value is SkillEvidenceInput {
  if (!value || typeof value !== "object") return false;
  const evidence = value as Record<string, unknown>;
  return typeof evidence.name === "string" &&
    typeof evidence.category === "string" &&
    (evidence.source === "GITHUB_REPOSITORY_LANGUAGE" ||
      evidence.source === "STUDENT_PROJECT_TECH_STACK") &&
    (typeof evidence.sourceReference === "string" || evidence.sourceReference === null) &&
    typeof evidence.sourceLabel === "string";
}

export function isSuggestionEvidence(value: unknown): value is SkillSuggestionEvidence {
  if (!value || typeof value !== "object") return false;
  const evidence = value as Record<string, unknown>;
  return (evidence.source === "GITHUB_REPOSITORY_LANGUAGE" ||
      evidence.source === "STUDENT_PROJECT_TECH_STACK") &&
    (typeof evidence.sourceReference === "string" || evidence.sourceReference === null) &&
    typeof evidence.sourceLabel === "string";
}

export function mergeSkillEvidence(
  existing: unknown,
  incoming: SkillSuggestionEvidence[],
): SkillSuggestionEvidence[] {
  const merged = new Map<string, SkillSuggestionEvidence>();
  const current = Array.isArray(existing) ? existing.filter(isSuggestionEvidence) : [];
  for (const item of [...current, ...incoming]) {
    const key = `${item.source}:${item.sourceReference ?? ""}`.toLocaleLowerCase("en-US");
    merged.set(key, item);
  }
  return [...merged.values()];
}

export function projectTechStackEvidence(
  techStack: unknown,
  sourceReference: string | null,
): SkillEvidenceInput[] {
  if (!Array.isArray(techStack)) return [];
  return techStack
    .filter((name): name is string => typeof name === "string")
    .map((name) => name.trim())
    .filter((name) => name.length > 0 && name.length <= 80)
    .map((name) => ({
      name,
      category: categoryForSkill(name),
      source: "STUDENT_PROJECT_TECH_STACK",
      sourceReference,
      sourceLabel: "Student-provided project technology",
    }));
}
