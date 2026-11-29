/** Usage: node tests/capture-search-body.mjs — manual tool (not CI); needs Chrome (CHROME_PATH, default macOS path). */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures");
const VOLATILE = ["searchSessionId", "laplaceDeviceUuid", "userId"];

for (const { id, url } of JSON.parse(await readFile(path.join(FIXTURES, "search-urls.json"), "utf8"))) {
  if (!/^[a-zA-Z0-9._-]+$/.test(id)) throw new Error(`bad fixture id: ${id}`);
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.setUserAgent(
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
  );
  let body = null;
  page.on("request", (req) => {
    if (req.url().startsWith("https://api.mercari.jp/v2/entities:search") && req.method() === "POST") {
      body = req.postData();
    }
  });
  try {
    await page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });
    await new Promise((r) => setTimeout(r, 5000));
  } catch (err) {
    console.error(`${id}: navigation issue: ${err.message}`);
  }
  await browser.close();
  if (!body) {
    console.error(`${id}: NO entities:search request captured`);
    continue;
  }
  const parsed = JSON.parse(body);
  for (const key of VOLATILE) delete parsed[key];
  for (const key of VOLATILE) delete parsed.searchCondition[key];
  const out = path.join(FIXTURES, `${id}.browser.json`);
  await mkdir(FIXTURES, { recursive: true });
  await writeFile(out, JSON.stringify(parsed, null, 2));
  console.log(`${id}: captured -> ${out}`);
}
