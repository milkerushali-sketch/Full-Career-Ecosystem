import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  encryptSecret,
  isValidPlatformUsername,
  normalizeProfileUrl,
  syncCodeforces,
  syncGitHub,
  syncLeetCode,
} from "./codingProfiles";
import { computeAIAnalysis } from "./ai";

const originalFetch = globalThis.fetch;

function mockFetch(
  t: TestContext,
  response: (url: string) => Response | Promise<Response>,
): void {
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = (async (input: string | URL | Request) =>
    response(String(input))) as typeof fetch;
}

test("validates usernames and rejects profile URL mismatch or untrusted hosts", () => {
  assert.equal(isValidPlatformUsername("github", "octocat"), true);
  assert.equal(isValidPlatformUsername("github", "bad/name"), false);
  assert.equal(isValidPlatformUsername("codeforces", "tourist"), true);
  assert.equal(normalizeProfileUrl("codeforces", "tourist", "https://codeforces.com/profile/tourist"), "https://codeforces.com/profile/tourist");
  assert.equal(normalizeProfileUrl("codeforces", "tourist", "https://codeforces.com/profile/other"), null);
  assert.equal(normalizeProfileUrl("leetcode", "coder", "https://evil.example/u/coder"), null);
});

test("Codeforces public profile data is found but ownership remains unconfirmed", async (t) => {
  mockFetch(t, async (url) => new Response(JSON.stringify(
    url.includes("user.rating")
      ? [{ contestId: 1 }, { contestId: 2 }]
      : { status: "OK", result: [{ handle: "tourist", rating: 1900, maxRating: 2100, rank: "candidate master", maxRank: "master", contribution: 12 }] },
  ), { status: 200 }));

  const result = await syncCodeforces("tourist");
  assert.equal(result.accountExists, true);
  assert.equal(result.ownershipVerified, false);
  assert.equal(result.verificationStatus, "OWNERSHIP_UNCONFIRMED");
  assert.equal(result.stats.rating, 1900);
  assert.equal(result.stats.contestCount, 2);
});

test("Codeforces does not accept a missing or different returned handle", async (t) => {
  mockFetch(t, async () => new Response(JSON.stringify({
    status: "OK",
    result: [{ handle: "someone-else", rating: 100 }],
  }), { status: 200 }));

  const result = await syncCodeforces("tourist");
  assert.equal(result.accountExists, false);
  assert.equal(result.verificationStatus, "PROFILE_NOT_FOUND");
});

test("LeetCode checks that public data belongs to the requested username", async (t) => {
  mockFetch(t, async () => new Response(JSON.stringify({
    data: { matchedUser: { username: "different", submitStats: { acSubmissionNum: [] } } },
  }), { status: 200 }));

  const result = await syncLeetCode("coder");
  assert.equal(result.accountExists, false);
  assert.equal(result.ownershipVerified, false);
  assert.equal(result.verificationStatus, "PROFILE_NOT_FOUND");
});

test("GitHub OAuth identity mismatch is not treated as verified", async (t) => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-only-encryption-key-with-at-least-32-characters";
  t.after(() => {
    delete process.env.INTEGRATION_ENCRYPTION_KEY;
  });
  mockFetch(t, async () => new Response(JSON.stringify({ login: "different-user" }), { status: 200 }));

  const result = await syncGitHub("octocat", encryptSecret("test-access-token"));
  assert.equal(result.ownershipVerified, false);
  assert.equal(result.verificationStatus, "VERIFICATION_FAILED");
  assert.match(result.error ?? "", /does not match/i);
});

test("GitHub only marks ownership verified after OAuth identity matches", async (t) => {
  process.env.INTEGRATION_ENCRYPTION_KEY = "test-only-encryption-key-with-at-least-32-characters";
  t.after(() => {
    delete process.env.INTEGRATION_ENCRYPTION_KEY;
  });
  mockFetch(t, async (url) => {
    if (url.endsWith("/user")) return new Response(JSON.stringify({ login: "octocat" }), { status: 200 });
    if (url.includes("/repos?")) return new Response(JSON.stringify([{
      name: "hello-world",
      language: "TypeScript",
      html_url: "https://github.com/octocat/hello-world",
    }]), { status: 200 });
    return new Response(JSON.stringify({ login: "octocat", public_repos: 8, followers: 2, following: 3 }), { status: 200 });
  });

  const result = await syncGitHub("octocat", encryptSecret("test-access-token"));
  assert.equal(result.accountExists, true);
  assert.equal(result.ownershipVerified, true);
  assert.equal(result.verificationStatus, "VERIFIED");
  assert.equal(result.stats.publicRepos, 8);
  assert.equal(result.stats.recentRepositories, "hello-world");
  assert.deepEqual(result.skillEvidence, [{
    name: "TypeScript",
    category: "Programming Languages",
    source: "GITHUB_REPOSITORY_LANGUAGE",
    sourceReference: "https://github.com/octocat/hello-world",
    sourceLabel: "GitHub repository language",
  }]);
});

test("external rate limits and timeouts are reported as unavailable", async (t) => {
  mockFetch(t, async () => new Response("{}", { status: 429 }));
  const rateLimited = await syncCodeforces("tourist");
  assert.equal(rateLimited.verificationStatus, "PROVIDER_UNAVAILABLE");
  assert.equal(rateLimited.lastSyncStatus, "UNAVAILABLE");

  mockFetch(t, async () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  });
  const timedOut = await syncCodeforces("tourist");
  assert.equal(timedOut.verificationStatus, "PROVIDER_UNAVAILABLE");
  assert.match(timedOut.error ?? "", /timed out/i);
});

test("AI readiness does not count unverified or manually entered profile statistics", () => {
  const baseline = {
    cgpa: 0,
    backlogs: 0,
    skills: [],
    projectCount: 0,
    certCount: 0,
    internCount: 0,
    hasResume: false,
  };
  const noProfiles = computeAIAnalysis({ ...baseline, codingProfile: null });
  const publicLinkOnly = computeAIAnalysis({
    ...baseline,
    codingProfile: { syncData: {} },
  });
  assert.equal(publicLinkOnly.readinessScore, noProfiles.readinessScore);
  assert.equal(publicLinkOnly.strengths.some((strength) => strength.includes("LeetCode")), false);
});
