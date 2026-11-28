import { test } from "node:test";
import assert from "node:assert/strict";
import { manifestFor, authenticode } from "../scripts/release-tools.mjs";
import { toolingService } from "./tooling-helper.mjs";
test("release manifests require versions, signatures and secure artifact URLs", () => {
  const value = {
    version: "0.1.18",
    artifact: "TermSanity setup.exe",
    signature: "signed",
    baseUrl: "https://example.com/v0.1.18/",
  };
  const m = manifestFor(value);
  assert.equal(
    m.platforms["windows-x86_64"].url,
    "https://example.com/v0.1.18/TermSanity%20setup.exe",
  );
  assert.throws(() => manifestFor({ ...value, signature: "" }), /signature/);
  assert.throws(
    () => manifestFor({ ...value, baseUrl: "http://example.com" }),
    /HTTPS/,
  );
  assert.throws(
    () => manifestFor({ ...value, artifact: "../evil.exe" }),
    /filename/,
  );
  assert.throws(() => manifestFor({ ...value, version: "latest" }), /semantic/);
  assert.throws(
    () =>
      manifestFor({ ...value, baseUrl: "https://token:secret@example.com" }),
    /credentials/,
  );
  assert.ok(
    manifestFor({
      ...value,
      baseUrl: "http://127.0.0.1:9999",
      allowLoopback: true,
    }),
  );
});
test("optional Authenticode signing fails closed and never downgrades a failed signing request", () => {
  assert.equal(
    authenticode("app.exe", {}, () => {
      throw new Error("unexpected call");
    }),
    false,
  );
  assert.throws(
    () =>
      authenticode("app.exe", { SIGNTOOL_CERT: "abc" }, () => ({ status: 1 })),
    /signing failed/,
  );
  const calls = [];
  assert.equal(
    authenticode("app.exe", { SIGNTOOL_CERT: "abc" }, (...args) => {
      calls.push(args);
      return { status: 0 };
    }),
    true,
  );
  assert.equal(calls.length, 2);
  assert.ok(calls[0][1].includes("/sha1"));
  assert.ok(calls[1][1].includes("verify"));
});
test("update preparation creates a consistent backup and preserves the session list", async (t) => {
  const s = await toolingService(t, "update-prepare");
  const result = await s.rpc("update.prepare");
  assert.match(result.backup, /backup-.*sqlite$/);
  assert.deepEqual(result.sessions, []);
});
