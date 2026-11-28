import { test } from "node:test";
import assert from "node:assert/strict";
import { requireGuiIsolation } from "./gui-isolation.mjs";
test("GUI tests fail closed on the work desktop and self-hosted CI; hosted CI allows isolated input checks", (t) => {
  const keys = [
    "GITHUB_ACTIONS",
    "CI",
    "RUNNER_ENVIRONMENT",
    "TERMSANITY_TEST_DESKTOP",
  ];
  const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const k of keys)
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
  });
  for (const k of keys) delete process.env[k];
  assert.throws(() => requireGuiIsolation(), /GUI test blocked/);
  process.env.GITHUB_ACTIONS = "true";
  process.env.CI = "true";
  process.env.RUNNER_ENVIRONMENT = "self-hosted";
  assert.throws(
    () => requireGuiIsolation({ physicalInput: true }),
    /hosted CI/,
  );
  process.env.RUNNER_ENVIRONMENT = "github-hosted";
  assert.doesNotThrow(() => requireGuiIsolation({ physicalInput: true }));
});
