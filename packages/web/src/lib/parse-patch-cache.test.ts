import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePatchFilesCached } from "./parse-patch-cache";

const sampleDiff = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,2 @@
 const a = 1;
-const b = 2;
+const b = 3;
`;

test("parsePatchFilesCached returns the same parsed reference for repeated diff strings", () => {
  const first = parsePatchFilesCached(sampleDiff);
  const second = parsePatchFilesCached(sampleDiff);

  assert.equal(first, second);
  assert.equal(first.length, 1);
  assert.equal(first[0]?.name, "src/a.ts");
});
