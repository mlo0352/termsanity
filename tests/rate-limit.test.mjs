import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const file = resolve(".test-data/rate-limit-test.mjs");
await build({
  entryPoints: ["service/rate-limit.ts"],
  platform: "node",
  format: "esm",
  bundle: true,
  outfile: file,
});
const { TokenBucket } = await import(pathToFileURL(file));

test("a credential gets a burst, then refills at the configured rate", () => {
  const start = 1_000_000;
  const bucket = new TokenBucket(3, 60, start);
  assert.equal(bucket.take(start), true);
  assert.equal(bucket.take(start), true);
  assert.equal(bucket.take(start), true);
  assert.equal(bucket.take(start), false, "the burst is spent");
  assert.ok(bucket.waitMs(start) > 0, "the error can say how long to wait");
  // 60/min is one per second, so a second later exactly one call fits.
  assert.equal(bucket.take(start + 1000), true);
  assert.equal(bucket.take(start + 1000), false);
});

test("refill never exceeds the burst capacity", () => {
  const bucket = new TokenBucket(2, 600, 0);
  assert.equal(bucket.take(0), true);
  assert.equal(bucket.take(0), true);
  assert.equal(bucket.take(600000), true, "a long idle period refills the burst");
  assert.equal(bucket.take(600000), true);
  assert.equal(bucket.take(600000), false, "but not beyond it");
});
