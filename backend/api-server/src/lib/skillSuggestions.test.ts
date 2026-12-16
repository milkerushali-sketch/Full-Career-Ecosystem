import assert from "node:assert/strict";
import test from "node:test";
import {
  categoryForSkill,
  mergeSkillEvidence,
  normalizeSkillName,
  projectTechStackEvidence,
} from "./skillSuggestions";

test("normalizes names and assigns only deterministic skill categories", () => {
  assert.equal(normalizeSkillName("  Type   Script "), "type script");
  assert.equal(categoryForSkill("PostgreSQL"), "Database");
  assert.equal(categoryForSkill("Express.js"), "Frameworks & Libraries");
  assert.equal(categoryForSkill("HTML"), "Frontend");
  assert.equal(categoryForSkill("Shell"), "Tools");
  assert.equal(categoryForSkill("Unknown Library"), "Technical");
});

test("keeps all distinct evidence sources without assigning proficiency", () => {
  const existing = [{
    source: "GITHUB_REPOSITORY_LANGUAGE",
    sourceReference: "https://github.com/student/project",
    sourceLabel: "GitHub repository language",
  }];
  const merged = mergeSkillEvidence(existing, [
    {
      source: "GITHUB_REPOSITORY_LANGUAGE",
      sourceReference: "https://github.com/student/project",
      sourceLabel: "GitHub repository language",
    },
    {
      source: "STUDENT_PROJECT_TECH_STACK",
      sourceReference: null,
      sourceLabel: "Student-provided project technology",
    },
  ]);

  assert.equal(merged.length, 2);
  assert.equal("level" in merged[0]!, false);
});

test("ignores malformed project technologies and retains the project source", () => {
  const evidence = projectTechStackEvidence(
    ["React", "", 4, "x".repeat(81)],
    "https://github.com/student/app",
  );

  assert.deepEqual(evidence, [{
    name: "React",
    category: "Frameworks & Libraries",
    source: "STUDENT_PROJECT_TECH_STACK",
    sourceReference: "https://github.com/student/app",
    sourceLabel: "Student-provided project technology",
  }]);
});
