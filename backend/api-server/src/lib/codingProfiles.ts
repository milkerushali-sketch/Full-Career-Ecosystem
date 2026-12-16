import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { categoryForSkill } from "./skillSuggestions";

export type PlatformStatus =
  | "NOT_LINKED"
  | "PENDING"
  | "PROFILE_FOUND"
  | "VERIFIED"
  | "OWNERSHIP_UNCONFIRMED"
  | "PROFILE_NOT_FOUND"
  | "VERIFICATION_FAILED"
  | "PROVIDER_UNAVAILABLE";

export interface PlatformSync {
  status: PlatformStatus;
  accountExists: boolean | null;
  ownershipVerified: boolean;
  verificationStatus: PlatformStatus;
  verificationMethod: string;
  verifiedAt: string | null;
  dataSource: string;
  lastSyncedAt: string | null;
  lastSyncStatus: "SUCCESS" | "FAILED" | "UNAVAILABLE" | "PENDING";
  stats: Record<string, number | string | null>;
  skillEvidence?: Array<{
    name: string;
    category: string;
    source: "GITHUB_REPOSITORY_LANGUAGE";
    sourceReference: string;
    sourceLabel: string;
  }>;
  error?: string | null;
}

export type CodingProfileSyncData = Partial<
  Record<"github" | "leetcode" | "hackerrank" | "codeforces" | "duolingo", PlatformSync>
>;

function encryptionKey(): Buffer {
  const secret = process.env.INTEGRATION_ENCRYPTION_KEY;
  if (!secret || secret.length < 32) throw new Error("INTEGRATION_ENCRYPTION_KEY must be configured with at least 32 characters");
  return createHash("sha256").update(secret).digest();
}

export function encryptSecret(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
}

export function decryptSecret(value: string): string {
  const [version, ivText, tagText, ciphertextText] = value.split(":");
  if (version !== "v1" || !ivText || !tagText || !ciphertextText) {
    throw new Error("Invalid encrypted integration credential");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(ivText, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagText, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

export function pendingPlatform(dataSource: string): PlatformSync {
  return {
    status: "PENDING",
    accountExists: null,
    ownershipVerified: false,
    verificationStatus: "PENDING",
    verificationMethod: "Not yet checked",
    verifiedAt: null,
    dataSource,
    lastSyncedAt: null,
    lastSyncStatus: "PENDING",
    stats: {},
    error: null,
  };
}

export function notLinkedPlatform(): PlatformSync {
  return {
    status: "NOT_LINKED",
    accountExists: null,
    ownershipVerified: false,
    verificationStatus: "NOT_LINKED",
    verificationMethod: "No linked profile",
    verifiedAt: null,
    dataSource: "None",
    lastSyncedAt: null,
    lastSyncStatus: "PENDING",
    stats: {},
    error: null,
  };
}

export function integrationUnavailable(source: string): PlatformSync {
  return {
    status: "PROVIDER_UNAVAILABLE",
    accountExists: null,
    ownershipVerified: false,
    verificationStatus: "PROVIDER_UNAVAILABLE",
    verificationMethod: "Unsupported by provider",
    verifiedAt: null,
    dataSource: source,
    lastSyncedAt: null,
    lastSyncStatus: "UNAVAILABLE",
    stats: {},
    error: "Ownership verification and authorized student statistics are not supported by this integration.",
  };
}

export async function revokeGitHubToken(encryptedToken: string | null): Promise<"REVOKED" | "FAILED" | "NOT_REQUIRED"> {
  if (!encryptedToken) return "NOT_REQUIRED";
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return "FAILED";
  let token: string;
  try {
    token = decryptSecret(encryptedToken);
  } catch {
    return "FAILED";
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(`https://api.github.com/applications/${encodeURIComponent(clientId)}/grant`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ access_token: token }),
      signal: controller.signal,
    });
    return response.ok ? "REVOKED" : "FAILED";
  } catch {
    return "FAILED";
  } finally {
    clearTimeout(timeout);
  }
}

export function failedPlatform(
  source: string,
  error: string,
  status: "PROFILE_NOT_FOUND" | "VERIFICATION_FAILED" | "PROVIDER_UNAVAILABLE" = "PROVIDER_UNAVAILABLE",
): PlatformSync {
  return {
    ...pendingPlatform(source),
    status,
    accountExists: status === "PROFILE_NOT_FOUND" ? false : null,
    verificationStatus: status,
    lastSyncStatus: status === "PROVIDER_UNAVAILABLE" ? "UNAVAILABLE" : "FAILED",
    error,
  };
}

export function normalizeProfileUrl(platform: string, username: string, submittedUrl?: string | null): string | null {
  const pathByPlatform: Record<string, (value: string) => string> = {
    github: (value) => `/${value}`,
    leetcode: (value) => `/u/${value}`,
    hackerrank: (value) => `/profile/${value}`,
    codeforces: (value) => `/profile/${value}`,
    duolingo: (value) => `/profile/${value}`,
  };
  const hostByPlatform: Record<string, string[]> = {
    github: ["github.com", "www.github.com"],
    leetcode: ["leetcode.com", "www.leetcode.com"],
    hackerrank: ["hackerrank.com", "www.hackerrank.com"],
    codeforces: ["codeforces.com", "www.codeforces.com"],
    duolingo: ["duolingo.com", "www.duolingo.com"],
  };
  const makePath = pathByPlatform[platform];
  const allowedHosts = hostByPlatform[platform];
  if (!makePath || !allowedHosts || !username || /[\s/?#]/.test(username)) return null;
  let canonicalPath: string;
  try {
    canonicalPath = decodeURIComponent(makePath(username)).replace(/\/+$/, "").toLowerCase();
  } catch {
    return null;
  }
  if (!submittedUrl?.trim()) return `https://${allowedHosts[0]}${makePath(encodeURIComponent(username))}`;
  try {
    const url = new URL(submittedUrl);
    if (url.protocol !== "https:" || !allowedHosts.includes(url.hostname.toLowerCase())) return null;
    if (decodeURIComponent(url.pathname).replace(/\/+$/, "").toLowerCase() !== canonicalPath) return null;
    if (url.search || url.hash) return null;
    return `https://${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

export function isValidPlatformUsername(platform: string, username: string): boolean {
  const patterns: Record<string, RegExp> = {
    github: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/,
    leetcode: /^[A-Za-z0-9_-]{1,64}$/,
    hackerrank: /^[A-Za-z0-9_-]{1,64}$/,
    codeforces: /^[A-Za-z0-9_.-]{1,24}$/,
    duolingo: /^[A-Za-z0-9_-]{1,64}$/,
  };
  return patterns[platform]?.test(username) ?? false;
}

async function fetchJson(url: string, init?: RequestInit): Promise<{ ok: true; value: unknown } | { ok: false; status: number; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: response.status === 429
          ? "The platform is rate limiting requests. Try again shortly."
          : response.status === 401 || response.status === 403
            ? "The platform did not authorize this request. Reconnect if the issue persists."
            : response.status === 404
              ? "The requested platform profile could not be found."
              : response.status >= 500
                ? "The platform is temporarily unavailable. Try again shortly."
                : "We could not retrieve information from the connected platform.",
      };
    }
    try {
      return { ok: true, value: await response.json() };
    } catch {
      return { ok: false, status: 502, error: "The platform returned an unreadable response. Try again shortly." };
    }
  } catch (error) {
    return {
      ok: false,
      status: error instanceof Error && error.name === "AbortError" ? 504 : 503,
      error: error instanceof Error && error.name === "AbortError"
        ? "The platform request timed out. Try again shortly."
        : "We could not connect to the platform. Try again shortly.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function syncCodeforces(handle: string): Promise<PlatformSync> {
  if (!isValidPlatformUsername("codeforces", handle)) {
    return failedPlatform("Codeforces Official Public API", "Invalid Codeforces handle.", "VERIFICATION_FAILED");
  }
  const result = await fetchJson(`https://codeforces.com/api/user.info?handles=${encodeURIComponent(handle)}`);
  if (!result.ok) {
    return failedPlatform("Codeforces Official Public API", result.error, result.status === 404 ? "PROFILE_NOT_FOUND" : result.status === 429 || result.status === 0 || result.status >= 500 ? "PROVIDER_UNAVAILABLE" : "VERIFICATION_FAILED");
  }
  const body = result.value as { status?: string; comment?: string; result?: Array<Record<string, unknown>> };
  const user = body.status === "OK" ? body.result?.[0] : undefined;
  if (!user || typeof user.handle !== "string" || user.handle.toLowerCase() !== handle.toLowerCase()) {
    return failedPlatform("Codeforces Official Public API", "Codeforces account not found or returned handle did not match.", "PROFILE_NOT_FOUND");
  }
  const contestHistory = await fetchJson(`https://codeforces.com/api/user.rating?handle=${encodeURIComponent(handle)}`);
  const ratingChanges = contestHistory.ok && Array.isArray(contestHistory.value)
    ? contestHistory.value
    : [];
  const now = new Date().toISOString();
  return {
    status: "PROFILE_FOUND",
    accountExists: true,
    ownershipVerified: false,
    verificationStatus: "OWNERSHIP_UNCONFIRMED",
    verificationMethod: "Official public user.info API; ownership challenge is not available",
    verifiedAt: null,
    dataSource: "Codeforces Official Public API",
    lastSyncedAt: now,
    lastSyncStatus: "SUCCESS",
    stats: {
      rating: typeof user.rating === "number" ? user.rating : null,
      maxRating: typeof user.maxRating === "number" ? user.maxRating : null,
      rank: typeof user.rank === "string" ? user.rank : null,
      maxRank: typeof user.maxRank === "string" ? user.maxRank : null,
      contribution: typeof user.contribution === "number" ? user.contribution : null,
      contestCount: contestHistory.ok && Array.isArray(contestHistory.value)
        ? ratingChanges.length
        : null,
    },
  };
}

export async function syncLeetCode(username: string): Promise<PlatformSync> {
  if (!isValidPlatformUsername("leetcode", username)) {
    return failedPlatform("LeetCode unofficial public GraphQL", "Invalid LeetCode username.", "VERIFICATION_FAILED");
  }
  const query = `query getProfile($username: String!) { matchedUser(username: $username) { username submitStats { acSubmissionNum { difficulty count } } } }`;
  const result = await fetchJson("https://leetcode.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { username } }),
  });
  if (!result.ok) {
    return failedPlatform("LeetCode unofficial public GraphQL", result.error, result.status === 404 ? "PROFILE_NOT_FOUND" : result.status === 429 || result.status === 0 || result.status >= 500 ? "PROVIDER_UNAVAILABLE" : "VERIFICATION_FAILED");
  }
  const body = result.value as {
    data?: { matchedUser?: { username?: string; submitStats?: { acSubmissionNum?: Array<{ difficulty?: string; count?: number }> } } };
  };
  const matched = body.data?.matchedUser;
  if (!matched || matched.username?.toLowerCase() !== username.toLowerCase()) {
    return failedPlatform("LeetCode unofficial public GraphQL", "LeetCode public profile not found or returned username did not match.", "PROFILE_NOT_FOUND");
  }
  const all = matched.submitStats?.acSubmissionNum?.find((item) => item.difficulty === "All");
  const now = new Date().toISOString();
  return {
    status: "PROFILE_FOUND",
    accountExists: true,
    ownershipVerified: false,
    verificationStatus: "OWNERSHIP_UNCONFIRMED",
    verificationMethod: "Unofficial public GraphQL endpoint; ownership cannot be proven",
    verifiedAt: null,
    dataSource: "LeetCode unofficial public GraphQL",
    lastSyncedAt: now,
    lastSyncStatus: "SUCCESS",
    stats: { problemsSolved: typeof all?.count === "number" ? all.count : null },
  };
}

export async function syncGitHub(username: string, accessTokenEncrypted?: string | null): Promise<PlatformSync> {
  if (!isValidPlatformUsername("github", username)) {
    return failedPlatform("GitHub Official OAuth and REST API", "Invalid GitHub username.", "VERIFICATION_FAILED");
  }

  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  let verified = false;
  if (accessTokenEncrypted) {
    try {
      headers.Authorization = `Bearer ${decryptSecret(accessTokenEncrypted)}`;
      const authenticated = await fetchJson("https://api.github.com/user", { headers });
      if (!authenticated.ok) {
        return failedPlatform("GitHub Official OAuth and REST API", authenticated.error, authenticated.status === 429 || authenticated.status === 0 || authenticated.status >= 500 ? "PROVIDER_UNAVAILABLE" : "VERIFICATION_FAILED");
      }
      const authenticatedUser = authenticated.value as { login?: string };
      if (!authenticatedUser.login || authenticatedUser.login.toLowerCase() !== username.toLowerCase()) {
        return failedPlatform("GitHub Official OAuth and REST API", "This GitHub account does not match the connected identity.", "VERIFICATION_FAILED");
      }
      verified = true;
    } catch {
      return failedPlatform("GitHub Official OAuth", "Stored GitHub OAuth token could not be decrypted.", "VERIFICATION_FAILED");
    }
  }

  const publicProfile = await fetchJson(`https://api.github.com/users/${encodeURIComponent(username)}`, { headers });
  if (!publicProfile.ok) {
    if (verified) {
      const now = new Date().toISOString();
      return {
        status: "VERIFIED",
        accountExists: true,
        ownershipVerified: true,
        verificationStatus: "VERIFIED",
        verificationMethod: "GitHub OAuth authenticated identity matched linked username",
        verifiedAt: now,
        dataSource: "GitHub Official OAuth identity; public statistics unavailable",
        lastSyncedAt: null,
        lastSyncStatus: "UNAVAILABLE",
        stats: {},
        error: publicProfile.error,
      };
    }
    return failedPlatform("GitHub Official REST API", publicProfile.error, publicProfile.status === 429 || publicProfile.status === 0 || publicProfile.status >= 500 ? "PROVIDER_UNAVAILABLE" : "PROFILE_NOT_FOUND");
  }
  const profile = publicProfile.value as Record<string, unknown>;
  const repositoriesResult = await fetchJson(
    `https://api.github.com/users/${encodeURIComponent(username)}/repos?type=owner&sort=updated&per_page=100`,
    { headers },
  );
  const repositories = repositoriesResult.ok && Array.isArray(repositoriesResult.value)
    ? repositoriesResult.value
        .filter((repository): repository is { name: string; language?: string | null; html_url?: string } =>
          typeof repository === "object" && repository !== null &&
          "name" in repository && typeof repository.name === "string")
    : [];
  const repositoryNames = repositories
    .slice(0, 5)
    .map((repository) => repository.name);
  const skillEvidence = Array.from(new Map(
    repositories
      .filter((repository) =>
        typeof repository.language === "string" &&
        repository.language.trim().length > 0 &&
        typeof repository.html_url === "string" &&
        /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(repository.html_url),
      )
      .map((repository) => [`${repository.language!.toLowerCase()}:${repository.html_url!.toLowerCase()}`, {
        name: repository.language!.trim(),
        category: categoryForSkill(repository.language!, "Programming Languages"),
        source: "GITHUB_REPOSITORY_LANGUAGE" as const,
        sourceReference: repository.html_url!,
        sourceLabel: "GitHub repository language",
      }]),
  ).values());
  if (typeof profile.login !== "string" || profile.login.toLowerCase() !== username.toLowerCase()) {
    return failedPlatform("GitHub Official REST API", "GitHub account not found or returned username did not match.", "PROFILE_NOT_FOUND");
  }
  const now = new Date().toISOString();
  return {
    status: verified ? "VERIFIED" : "PROFILE_FOUND",
    accountExists: true,
    ownershipVerified: verified,
    verificationStatus: verified ? "VERIFIED" : "OWNERSHIP_UNCONFIRMED",
    verificationMethod: verified ? "GitHub OAuth authenticated identity matched linked username" : "GitHub public REST API; ownership not checked",
    verifiedAt: verified ? now : null,
    dataSource: verified ? "GitHub Official OAuth and REST API" : "GitHub Official REST API",
    lastSyncedAt: now,
    lastSyncStatus: "SUCCESS",
    stats: {
      publicRepos: typeof profile.public_repos === "number" ? profile.public_repos : null,
      followers: typeof profile.followers === "number" ? profile.followers : null,
      following: typeof profile.following === "number" ? profile.following : null,
      recentRepositories: repositoriesResult.ok && Array.isArray(repositoriesResult.value)
        ? repositoryNames.join(", ")
        : null,
    },
    skillEvidence,
  };
}
