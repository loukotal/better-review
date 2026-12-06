import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import test from "node:test";

import { STORE_BASE_DIR } from "../store";
import {
  checkNativeSandbox,
  createNativeSandbox,
  nativeScratchRoot,
  seatbeltProfile,
} from "./native-sandbox";

test("the Seatbelt profile denies by default, hides homes and re-allows only review paths", () => {
  const profile = seatbeltProfile(
    {
      readable: ["/Users/me/.local/share/better-review/worktrees/a"],
      writable: "/Users/me/scratch",
    },
    "/Users/me",
  );
  const lines = profile.split("\n");
  assert.equal(lines[1], "(deny default)");
  assert.doesNotMatch(profile, /network/);
  const denyHomes = lines.findIndex(
    (l) => l.startsWith("(deny file-read*") && l.includes('"/Users"'),
  );
  const allowReview = lines.findIndex(
    (l) => l.startsWith("(allow file-read*") && l.includes("worktrees/a") && l.includes("scratch"),
  );
  // Last match wins: the review paths must come after the home-directory denial.
  assert.ok(denyHomes > 0 && allowReview > denyHomes, profile);
  assert.match(profile, /\(allow file-write\* \(subpath "\/Users\/me\/scratch"\)\)/);
  // A home outside /Users is denied explicitly.
  assert.match(
    seatbeltProfile({ readable: [], writable: "/x" }, "/opt/home/me"),
    /"\/opt\/home\/me"/,
  );
  assert.throws(() => seatbeltProfile({ readable: ['/tmp/a"b'], writable: "/x" }), /Unsupported/);
});

const hasBwrap = process.platform === "linux" && spawnSync("bwrap", ["--version"]).status === 0;

test(
  "native sandbox (bubblewrap): no network, no reads outside the review, no escapes",
  { skip: !hasBwrap && "needs Linux with bubblewrap", timeout: 60_000 },
  async (t) => {
    const cacheRoot = path.join(STORE_BASE_DIR, "git-cache", "github");
    await mkdir(cacheRoot, { recursive: true });
    const root = await mkdtemp(path.join(cacheRoot, "native-sandbox-test-"));
    const secret = path.join(STORE_BASE_DIR, `native-sandbox-secret-${path.basename(root)}`);
    await writeFile(secret, "TOP SECRET\n");
    t.after(async () => {
      await rm(root, { recursive: true, force: true });
      await rm(secret, { force: true });
    });
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    git("init", "-q", "--initial-branch=main", "seed");
    await writeFile(path.join(root, "seed", "a.ts"), "one\ntwo\nthree\n");
    await symlink(secret, path.join(root, "seed", "escape"));
    git("-C", "seed", "add", ".");
    git(
      "-C",
      "seed",
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-qm",
      "c",
    );
    git("clone", "-q", "--bare", "seed", "cache.git");
    git(
      "--git-dir=cache.git",
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(root, "checkout"),
      "HEAD",
    );
    const identity = {
      owner: "o",
      repo: "r",
      number: 1,
      headSha: git("-C", "seed", "rev-parse", "HEAD"),
      worktreePath: path.join(root, "checkout"),
    };
    const sandbox = await createNativeSandbox(identity, `conv-${path.basename(root)}`);
    await sandbox.beginSubmission();
    try {
      const head = await sandbox.execStructured("git -c safe.directory='*' rev-parse HEAD");
      assert.equal(head.exitCode, 0, head.stderr);
      assert.equal(head.stdout.trim(), identity.headSha);
      assert.equal(await sandbox.readLines("a.ts", 2, 1), "2: two\n");

      // Files outside the review: not readable from a command, nor through a symlink.
      assert.notEqual((await sandbox.exec(`cat ${secret}`)).exitCode, 0);
      assert.notEqual((await sandbox.exec("cat escape")).exitCode, 0);
      await assert.rejects(sandbox.readFile("escape"), /restricted/);
      await assert.rejects(sandbox.readFile(secret), /restricted/);
      await assert.rejects(sandbox.readFile("../../../../.ssh/id_ed25519"), /restricted/);
      assert.notEqual((await sandbox.exec(`ls ${homedir()}/.ssh`)).exitCode, 0);

      // The server's environment (API keys, tokens) never reaches commands.
      process.env.BETTER_REVIEW_FAKE_SECRET = "leak";
      assert.equal((await sandbox.exec('printf "%s" "$BETTER_REVIEW_FAKE_SECRET"')).stdout, "");
      delete process.env.BETTER_REVIEW_FAKE_SECRET;

      // The worktree is read-only; scratch ($HOME) is writable.
      assert.notEqual((await sandbox.exec("echo x > a.ts")).exitCode, 0);
      assert.equal(
        (await sandbox.exec('echo hi > "$HOME/note" && cat "$HOME/note"')).stdout,
        "hi\n",
      );
      await assert.rejects(
        sandbox.writeFile(path.join(identity.worktreePath, "b.ts"), "x"),
        /restricted/,
      );

      // No network, not even loopback to the review server.
      const net = await sandbox.exec(
        "exec 3<>/dev/tcp/127.0.0.1/22 2>/dev/null && echo open || echo closed; (command -v curl >/dev/null && curl -s -m 3 https://example.com >/dev/null && echo online) || echo offline",
      );
      assert.doesNotMatch(net.stdout, /online|open/);

      // A runaway command is killed at its deadline.
      const started = Date.now();
      const slow = await sandbox.exec("sleep 30", { timeoutMs: 500 });
      assert.notEqual(slow.exitCode, 0);
      assert.ok(Date.now() - started < 5_000);
    } finally {
      await sandbox.endSubmission();
    }
    assert.equal(
      spawnSync("test", ["-e", nativeScratchRoot(`conv-${path.basename(root)}`)]).status,
      1,
    );
  },
);

test(
  "the native sandbox passes its own startup self-check",
  { skip: !hasBwrap && "needs Linux with bubblewrap", timeout: 60_000 },
  async () => {
    await checkNativeSandbox();
  },
);
