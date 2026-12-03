import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertReleaseIdentity,
  expectedBinaryAssetNames,
  validateLocalReleaseDirectory,
  validateRemoteReleaseMetadata,
} from "./release-artifacts.mjs";

export function githubApi(method, endpoint, options = {}) {
  const arguments_ = ["api", "--method", method, endpoint];
  if (options.file) {
    arguments_.push("--header", "Content-Type: application/octet-stream", "--input", options.file);
  } else if (options.body !== undefined) {
    arguments_.push("--header", "Content-Type: application/json", "--input", "-");
  }
  const response = execFileSync("gh", arguments_, {
    input: options.body === undefined ? undefined : JSON.stringify(options.body),
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "inherit"],
  });
  return response.trim() ? JSON.parse(response) : undefined;
}

function assertId(id) {
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(`Invalid GitHub release or asset ID: ${id}`);
  }
}

function assertDraft(release, tag, releaseId) {
  assertId(releaseId);
  if (
    release?.id !== releaseId ||
    release.tag_name !== tag ||
    release.draft !== true ||
    release.prerelease !== false
  ) {
    throw new Error(`Release ${releaseId} is not the expected unpublished stable draft for ${tag}`);
  }
}

function listAll(api, endpoint) {
  const result = [];
  for (let page = 1; ; page += 1) {
    const entries = api("GET", `${endpoint}?per_page=100&page=${page}`);
    if (!Array.isArray(entries)) {
      throw new Error(`Expected a GitHub list response from ${endpoint}`);
    }
    result.push(...entries);
    if (entries.length < 100) return result;
  }
}

function resolveDraft({ api, repository, tag, sha }) {
  const endpoint = `repos/${repository}/releases`;
  const matches = listAll(api, endpoint).filter((release) => release.tag_name === tag);
  if (matches.some((release) => release.draft !== true || release.prerelease !== false)) {
    throw new Error(`Refusing to overwrite a published or prerelease release for ${tag}`);
  }
  if (matches.length > 1) {
    throw new Error(`Multiple drafts for ${tag}; resolve release IDs ${matches.map((r) => r.id).join(", ")} before retrying`);
  }
  if (matches.length === 1) {
    assertDraft(matches[0], tag, matches[0].id);
    return matches[0];
  }
  if (!/^[a-f0-9]{40}$/.test(sha ?? "")) {
    throw new Error("A full release commit SHA is required to create a draft");
  }
  const notes = api("POST", `${endpoint}/generate-notes`, {
    body: { tag_name: tag, target_commitish: sha },
  });
  if (typeof notes?.body !== "string") {
    throw new Error("GitHub did not return release notes");
  }
  const release = api("POST", endpoint, {
    body: {
      tag_name: tag,
      target_commitish: sha,
      name: tag,
      body: notes.body,
      draft: true,
      prerelease: false,
    },
  });
  assertDraft(release, tag, release?.id);
  return release;
}

function uploadFiles({ api, repository, tag, releaseId, directory, names }) {
  const endpoint = `repos/${repository}/releases/${releaseId}`;
  const release = api("GET", endpoint);
  assertDraft(release, tag, releaseId);
  const assets = listAll(api, `${endpoint}/assets`);
  for (const name of names) {
    for (const existing of assets.filter((asset) => asset.name === name)) {
      assertId(existing.id);
      api("DELETE", `repos/${repository}/releases/assets/${existing.id}`);
    }
    const uploaded = api(
      "POST",
      `https://uploads.github.com/repos/${repository}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`,
      { file: path.join(directory, name) },
    );
    assertId(uploaded?.id);
    if (uploaded.name !== name || uploaded.state !== "uploaded") {
      throw new Error(`GitHub did not finish uploading ${name} to release ${releaseId}`);
    }
  }
  return release;
}

export function prepareRelease({ api, repository, version, tag, sha, directory }) {
  assertReleaseIdentity({ version, tag, repository });
  validateLocalReleaseDirectory({ directory, version, tag, repository, includeManifest: false });
  const draft = resolveDraft({ api, repository, tag, sha });
  return uploadFiles({
    api, repository, tag, releaseId: draft.id, directory, names: expectedBinaryAssetNames(tag),
  });
}

export function uploadManifest({ api, repository, version, tag, releaseId, directory }) {
  assertReleaseIdentity({ version, tag, repository });
  assertId(releaseId);
  validateLocalReleaseDirectory({ directory, version, tag, repository, includeManifest: true });
  return uploadFiles({ api, repository, tag, releaseId, directory, names: ["latest.json"] });
}

export function publishRelease({ api, repository, version, tag, releaseId, directory }) {
  assertReleaseIdentity({ version, tag, repository });
  assertId(releaseId);
  const endpoint = `repos/${repository}/releases/${releaseId}`;
  const draft = api("GET", endpoint);
  assertDraft(draft, tag, releaseId);
  validateRemoteReleaseMetadata({
    release: draft, localDirectory: directory, version, tag, repository, expectDraft: true,
  });
  const published = api("PATCH", endpoint, {
    body: { draft: false, prerelease: false, make_latest: "true" },
  });
  if (
    published?.id !== releaseId || published.tag_name !== tag ||
    published.draft !== false || published.prerelease !== false
  ) {
    throw new Error(`Unexpected publication response for release ${releaseId}; inspect its remote state`);
  }
  return published;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {
    api: githubApi,
    repository: process.env.GITHUB_REPOSITORY,
    version: process.env.RELEASE_VERSION,
    tag: process.env.RELEASE_TAG,
    sha: process.env.GITHUB_SHA,
    releaseId: Number(process.env.RELEASE_ID),
    directory: path.resolve("release"),
  };
  const command = process.argv[2];
  if (command === "prepare") {
    const release = prepareRelease(options);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `id=${release.id}\n`);
    console.log(`Prepared draft ${release.id} for ${options.tag}`);
  } else if (command === "upload-manifest") {
    uploadManifest(options);
    console.log(`Uploaded latest.json to draft ${options.releaseId}`);
  } else if (command === "publish") {
    const release = publishRelease(options);
    console.log(`Published ${options.tag}: ${release.html_url}`);
  } else {
    throw new Error(`Unsupported release command: ${command}`);
  }
}
