import test from "node:test";
import assert from "node:assert/strict";
import { celebrationUploadKey, isFreshCelebrationDraft, readCelebrationImages } from "../src/services/home/CelebrationImages.ts";

test("N01 FIX3 accepts old media and UploadThing URLs on both supported hosts", () => {
  const sources = ["https://firebasestorage.googleapis.com/v0/b/x/o/y", "https://utfs.io/f/abc-123", "https://app123.ufs.sh/f/abc_456", "https://ufs.sh/f/abc"];
  const images = sources.map((url, i) => ({ id: String(i), url, ratio: "4:5" }));
  assert.deepEqual(readCelebrationImages(images), images);
  assert.equal(celebrationUploadKey(sources[1]), "abc-123");
  assert.equal(celebrationUploadKey(sources[2]), "abc_456");
});
test("N01 FIX3 rejects foreign, insecure and malformed UploadThing URLs", () => {
  for (const url of ["https://evil.ufs.sh.example/f/a","https://evilufs.sh/f/a","http://utfs.io/f/a","https://utfs.io/a","https://utfs.io/f/a%2Fb","https://x@utfs.io/f/a","https://utfs.io/f/a/b","https://utfs.io:444/f/a","https://utfs.io/f/"]) {
    assert.equal(celebrationUploadKey(url), null);
    assert.deepEqual(readCelebrationImages([{id:"a",url,ratio:"1:1"}]), []);
  }
});
test("N01 FIX3 preserves strict ratios, ordering and eight-image maximum", () => {
  const images = Array.from({length: 10}, (_, i) => ({id:String(i),url:`https://app.ufs.sh/f/key${i}`,ratio:"9:16"}));
  assert.deepEqual(readCelebrationImages([{...images[0],ratio:"16:9"},...images]), images.slice(0,8));
});
test("N01 FIX3 draft expires with a safety margin before orphan cleanup", () => {
  const hour = 3600000;
  assert.equal(isFreshCelebrationDraft(hour, 13*hour-1), true);
  assert.equal(isFreshCelebrationDraft(hour, 13*hour), false);
  assert.equal(isFreshCelebrationDraft(hour, 0), false);
  assert.equal(isFreshCelebrationDraft(NaN, hour), false);
});
