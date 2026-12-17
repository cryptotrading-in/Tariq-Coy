import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { addDays, isTuesday, validDate } from "../src/runway.js";

test("Runway duty dates require a valid ISO calendar date", () => {
  assert.equal(validDate("2026-12-22"), true);
  assert.equal(validDate("2026-02-30"), false);
  assert.equal(validDate("22-12-2026"), false);
});

test("Runway duty starts on Tuesday and spans 15 inclusive calendar days", () => {
  const start = "2026-12-22";
  assert.equal(isTuesday(start), true);
  assert.equal(isTuesday("2026-12-23"), false);
  assert.equal(addDays(start, 14), "2027-01-05");
  assert.equal(isTuesday(addDays(start, 14)), true);
});

test("main application inline script parses after adding Runway Duties UI", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const scripts = [...html.matchAll(/<script[^>]*>([\\s\\S]*?)<\\/script>/g)].map(match => match[1]);
  const appScript = scripts.find(script => script.includes("function runwayDuties"));
  assert.ok(appScript, "Runway Duties application script should be present");
  assert.doesNotThrow(() => new vm.Script(appScript));
});
