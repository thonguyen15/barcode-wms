import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseMercariSearchUrl } from "../src/search_condition.mjs";
import { buildSearchBody } from "../src/mercari.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VOLATILE = ["searchSessionId", "laplaceDeviceUuid", "userId"];

function fieldPaths(value, base = "") {
  if (Array.isArray(value)) return value.flatMap((v, i) => fieldPaths(v, `${base}[${i}]`));
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .flatMap((k) => fieldPaths(value[k], base ? `${base}.${k}` : k));
  }
  return [base];
}

function diffPaths(a, b) {
  const paths = [...new Set([...fieldPaths(a), ...fieldPaths(b)])];
  return paths.filter((p) => JSON.stringify(a[p]) !== JSON.stringify(b[p]));
}

test("parsed bodies match the captured browser bodies", async () => {
  const urls = JSON.parse(await readFile(path.join(HERE, "fixtures", "search-urls.json"), "utf8"));
  let compared = 0;
  const failures = [];
  for (const { id, url } of urls) {
    const file = path.join(HERE, "fixtures", `${id}.browser.json`);
    let browserBody;
    try {
      browserBody = JSON.parse(await readFile(file, "utf8"));
    } catch {
      failures.push(`${id}: fixture file missing (${file})`);
      continue;
    }
    for (const key of VOLATILE) delete browserBody[key];
    for (const key of VOLATILE) delete browserBody.searchCondition[key];
    const ours = JSON.parse(buildSearchBody(parseMercariSearchUrl(url), { pageSize: 120 }));
    for (const key of VOLATILE) delete ours[key];
    for (const key of VOLATILE) delete ours.searchCondition[key];
    const diffs = diffPaths(browserBody, ours);
    compared += Object.keys(browserBody).length + Object.keys(browserBody.searchCondition).length;
    if (diffs.length) failures.push(`${id}: ${diffs.join(", ")}`);
  }
  assert.equal(failures.length, 0, failures.join("\n"));
  assert.ok(compared > 0, "no fixture pairs compared");
});
