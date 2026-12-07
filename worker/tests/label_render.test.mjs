import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseAtlas } from "../src/label/atlas.mjs";
import { composeLabel, LABEL_WIDTH, LABEL_HEIGHT } from "../src/label/render.mjs";

test("composeLabel renders a valid 548x338 shipping label PNG with Japanese text", async () => {
  const buf = fs.readFileSync(new URL("../src/label/atlas.bin", import.meta.url));
  const atlas = parseAtlas(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const png = await composeLabel(
    atlas,
    { mvd: "0000", name: "デバイスの保証状況と特典を見る。", serial_clean: "TEST" },
    "test-token-123",
  );
  assert.ok(png instanceof Uint8Array);
  assert.ok(png.length > 1000);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.equal(view.getUint32(0), 0x89504e47);
  assert.equal(view.getUint32(16), LABEL_WIDTH);
  assert.equal(view.getUint32(20), LABEL_HEIGHT);
});
