import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseMercariSearchUrl } from "../src/search_condition.mjs";
import { buildSearchBody } from "../src/mercari.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VOLATILE = ["searchSessionId", "laplaceDeviceUuid", "userId"];

/** Recursively diff two JSON values and return "path: a != b" strings for every differing leaf. */
export function diffPaths(a, b, base = "") {
  if (Array.isArray(a) || Array.isArray(b)) {
    const len = Math.max(a?.length ?? 0, b?.length ?? 0);
    const out = [];
    for (let i = 0; i < len; i++) {
      out.push(...diffPaths(a?.[i], b?.[i], `${base}[${i}]`));
    }
    return out;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) => diffPaths(a[k], b[k], base ? `${base}.${k}` : k));
  }
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const show = (v) => JSON.stringify(v ?? null);
  return [`${base}: ${show(a)} != ${show(b)}`];
}

async function loadFixture(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

function strippedBody(rawBody) {
  const body = structuredClone(rawBody);
  for (const key of VOLATILE) delete body[key];
  for (const key of VOLATILE) delete body.searchCondition[key];
  return body;
}

test("the diff helper reports nested mutations", async () => {
  const fixture = await loadFixture(path.join(HERE, "fixtures", "dat-macbook.browser.json"));
  const body = strippedBody(fixture);

  const wrongKeyword = structuredClone(body);
  wrongKeyword.searchCondition.keyword = "TOTALLY WRONG";
  assert.deepEqual(diffPaths(body, wrongKeyword), [
    'searchCondition.keyword: "MacBook Pro M5 Max 64GB/2TB" != "TOTALLY WRONG"',
  ]);

  const liveWatch = strippedBody(await loadFixture(path.join(HERE, "fixtures", "live-watch.browser.json")));
  const wrongCondition = structuredClone(liveWatch);
  wrongCondition.searchCondition.itemConditionId[1] = 99;
  assert.deepEqual(diffPaths(liveWatch, wrongCondition), ["searchCondition.itemConditionId[1]: 2 != 99"]);

  const attributesBody = strippedBody(await loadFixture(path.join(HERE, "fixtures", "attributes.browser.json")));
  const wrongAttribute = structuredClone(attributesBody);
  wrongAttribute.searchCondition.attributes[0].values[0] = "broken";
  assert.deepEqual(diffPaths(attributesBody, wrongAttribute), [
    'searchCondition.attributes[0].values[0]: "10" != "broken"',
  ]);

  assert.deepEqual(diffPaths(body, structuredClone(body)), []);
});

test("parsed bodies match the captured browser bodies", async () => {
  const urls = JSON.parse(await readFile(path.join(HERE, "fixtures", "search-urls.json"), "utf8"));
  let compared = 0;
  const failures = [];
  for (const { id, url } of urls) {
    const file = path.join(HERE, "fixtures", `${id}.browser.json`);
    let browserBody;
    try {
      browserBody = strippedBody(await loadFixture(file));
    } catch {
      failures.push(`${id}: fixture file missing (${file})`);
      continue;
    }
    const ours = strippedBody(JSON.parse(buildSearchBody(parseMercariSearchUrl(url), { pageSize: 120 })));
    const diffs = diffPaths(browserBody, ours);
    const leaves = leafCount(browserBody);
    compared += diffs.length ? 0 : leaves;
    if (diffs.length) failures.push(`${id}: ${diffs.join("; ")}`);
    else console.log(`${id}: ${leaves} leaf fields compared, 0 differences`);
  }
  assert.equal(failures.length, 0, failures.join("\n"));
  assert.ok(compared > 0, "no fixture pairs compared");
});

function leafCount(value) {
  if (Array.isArray(value)) return value.reduce((sum, v) => sum + leafCount(v), 0);
  if (value && typeof value === "object") {
    return Object.values(value).reduce((sum, v) => sum + leafCount(v), 0);
  }
  return 1;
}
