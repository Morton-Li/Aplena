import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { URL } from "node:url";
import { prepareRelease, publishRelease, uploadManifest } from "./github-release.mjs";
import {
  buildUpdaterManifest,
  deterministicJson,
  expectedBinaryAssetNames,
  expectedPublishedAssetNames,
  readSignatures,
  readUpdaterSizes,
} from "./release-artifacts.mjs";

const repository = "Morton-Li/Aplena";
const version = "2.3.4";
const tag = `v${version}`;
const sha = "a".repeat(40);
const base = `repos/${repository}/releases`;
const notes = "Release notes\n";

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function fixture(t, complete = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aplena-github-release-test-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const name of expectedBinaryAssetNames(tag)) {
    fs.writeFileSync(path.join(directory, name), `fixture:${name}\n`);
  }
  if (complete) writeManifest(directory);
  return directory;
}

function writeManifest(directory) {
  const manifest = buildUpdaterManifest({
    version,
    tag,
    repository,
    notes,
    publicationDate: "2026-12-03T12:00:00Z",
    signatures: readSignatures(directory, tag),
    sizes: readUpdaterSizes(directory, tag),
  });
  fs.writeFileSync(path.join(directory, "latest.json"), deterministicJson(manifest));
}

let nextAssetId = 1;
function asset(name, content) {
  return {
    id: nextAssetId++,
    name,
    state: "uploaded",
    size: content.length,
    digest: `sha256:${createHash("sha256").update(content).digest("hex")}`,
  };
}

function draft(id, overrides = {}) {
  return {
    id,
    name: tag,
    tag_name: tag,
    target_commitish: sha,
    body: notes,
    draft: true,
    prerelease: false,
    assets: [],
    ...overrides,
  };
}

function otherReleases() {
  return Array.from({ length: 100 }, (_, index) =>
    draft(100 + index, { tag_name: `v0.0.${index}`, draft: false }),
  );
}

function fakeGitHub(initial = []) {
  const releases = new Map(initial.map((release) => [release.id, clone(release)]));
  const calls = [];
  const api = (method, endpoint, options = {}) => {
    calls.push({ method, endpoint, options });
    const url = new URL(endpoint, "https://api.github.com/");
    const route = url.pathname.slice(1);
    const page = Number(url.searchParams.get("page") ?? 1);
    const perPage = Number(url.searchParams.get("per_page") ?? 100);
    const paginate = (values) => clone(values.slice((page - 1) * perPage, page * perPage));

    // Drafts remain inaccessible through tag lookup, as in the failed real run.
    if (method === "GET" && route === `${base}/tags/${tag}`) {
      throw Object.assign(new Error("404: draft is not discoverable by tag"), { status: 404 });
    }
    if (method === "GET" && route === base) {
      return paginate([...releases.values()]);
    }
    if (method === "POST" && route === `${base}/generate-notes`) {
      assert.equal(options.body.tag_name, tag);
      assert.equal(options.body.target_commitish, sha);
      return { name: tag, body: notes };
    }
    if (method === "POST" && route === base) {
      const id = Math.max(1000, ...releases.keys()) + 1;
      const release = draft(id, options.body);
      releases.set(id, release);
      return clone(release);
    }

    const releaseMatch = route.match(new RegExp(`^${base}/(\\d+)(/assets)?$`));
    if (releaseMatch) {
      const id = Number(releaseMatch[1]);
      const release = releases.get(id);
      assert.ok(release, `Unknown release ${id}`);
      if (method === "GET" && !releaseMatch[2]) return clone(release);
      if (method === "GET" && releaseMatch[2]) return paginate(release.assets);
      if (method === "PATCH" && !releaseMatch[2]) {
        Object.assign(release, options.body);
        return clone(release);
      }
      if (method === "POST" && releaseMatch[2]) {
        assert.equal(url.hostname, "uploads.github.com");
        const name = url.searchParams.get("name");
        assert.ok(name);
        assert.equal(release.assets.some((entry) => entry.name === name), false);
        const uploaded = asset(name, fs.readFileSync(options.file));
        release.assets.push(uploaded);
        return clone(uploaded);
      }
    }
    const assetMatch = route.match(new RegExp(`^${base}/assets/(\\d+)$`));
    if (method === "DELETE" && assetMatch) {
      const id = Number(assetMatch[1]);
      for (const release of releases.values()) {
        const index = release.assets.findIndex((entry) => entry.id === id);
        if (index >= 0) {
          release.assets.splice(index, 1);
          return undefined;
        }
      }
      assert.fail(`Unknown asset ${id}`);
    }
    assert.fail(`Unexpected GitHub request: ${method} ${endpoint}`);
  };
  return {
    api,
    calls,
    releases,
    mutations: () => calls.filter((call) => call.method !== "GET"),
    creations: () => calls.filter((call) => call.method === "POST" && call.endpoint === base),
  };
}

function options(api, directory, extra = {}) {
  return { api, repository, version, tag, sha, directory, ...extra };
}

test("one draft owns every asset and publication even when tag lookup cannot find it", (t) => {
  const directory = fixture(t);
  const github = fakeGitHub();
  const prepared = prepareRelease(options(github.api, directory));
  writeManifest(directory);
  const withManifest = uploadManifest(options(github.api, directory, { releaseId: prepared.id }));
  const published = publishRelease(options(github.api, directory, { releaseId: prepared.id }));

  assert.equal(github.creations().length, 1);
  assert.equal(withManifest.id, prepared.id);
  assert.equal(published.id, prepared.id);
  assert.equal(published.tag_name, tag);
  assert.equal(published.draft, false);
  assert.equal(published.prerelease, false);
  assert.deepEqual(
    github.releases.get(prepared.id).assets.map((entry) => entry.name).sort(),
    expectedPublishedAssetNames(tag).sort(),
  );
  const publish = github.calls.find((call) => call.method === "PATCH");
  assert.equal(publish.endpoint, `${base}/${prepared.id}`);
  assert.deepEqual(publish.options.body, {
    draft: false,
    prerelease: false,
    make_latest: "true",
  });
});

test("a partial draft on a later page is reused and stale assets are replaced on retry", (t) => {
  const directory = fixture(t);
  const staleBinary = asset(expectedBinaryAssetNames(tag)[0], "stale binary");
  const staleManifest = asset("latest.json", "stale manifest");
  const github = fakeGitHub([
    ...otherReleases(),
    draft(42, { assets: [staleBinary, staleManifest] }),
  ]);

  const prepared = prepareRelease(options(github.api, directory));
  assert.equal(prepared.id, 42);
  assert.equal(github.creations().length, 0);
  assert.ok(github.calls.some((call) => call.endpoint === `${base}?per_page=100&page=2`));
  writeManifest(directory);
  uploadManifest(options(github.api, directory, { releaseId: 42 }));
  const published = publishRelease(options(github.api, directory, { releaseId: 42 }));
  assert.equal(published.id, 42);
  assert.equal(published.draft, false);
  const deletedIds = github.calls
    .filter((call) => call.method === "DELETE")
    .map((call) => Number(call.endpoint.split("/").at(-1)));
  assert.ok(deletedIds.includes(staleBinary.id));
  assert.ok(deletedIds.includes(staleManifest.id));
  assert.deepEqual(
    github.releases.get(42).assets.map((entry) => entry.name).sort(),
    expectedPublishedAssetNames(tag).sort(),
  );
});

test("duplicate drafts, published releases, and prereleases block all mutations", (t) => {
  const directory = fixture(t);
  for (const initial of [
    [draft(41), draft(42)],
    [draft(42, { draft: false })],
    [draft(42, { prerelease: true })],
    [...otherReleases(), draft(42, { draft: false })],
  ]) {
    const github = fakeGitHub(initial);
    assert.throws(() => prepareRelease(options(github.api, directory)));
    assert.equal(github.mutations().length, 0);
  }
});

test("identity drift and incomplete or damaged evidence block upload and publication", (t) => {
  for (const scenario of ["id", "tag", "local asset", "remote manifest", "remote digest"]) {
    const directory = fixture(t, true);
    const release = draft(42, {
      assets: expectedPublishedAssetNames(tag).map((name) =>
        asset(name, fs.readFileSync(path.join(directory, name))),
      ),
    });
    const github = fakeGitHub([release]);
    const stored = github.releases.get(42);
    if (scenario === "id") stored.id = 43;
    if (scenario === "tag") stored.tag_name = "v9.9.9";
    if (scenario === "local asset") {
      fs.unlinkSync(path.join(directory, expectedBinaryAssetNames(tag)[0]));
    }
    if (scenario === "remote manifest") {
      stored.assets = stored.assets.filter((entry) => entry.name !== "latest.json");
    }
    if (scenario === "remote digest") stored.assets[0].digest = `sha256:${"0".repeat(64)}`;

    const action = scenario.startsWith("remote") ? publishRelease : uploadManifest;
    assert.throws(() => action(options(github.api, directory, { releaseId: 42 })), scenario);
    assert.equal(github.mutations().length, 0, scenario);
  }
});
