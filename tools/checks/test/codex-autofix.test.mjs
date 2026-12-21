import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../../..");
const script = join(root, ".github/scripts/codex-autofix.sh");
const bot = "chatgpt-codex-connector";
const thread = {
  id: "T1",
  path: "src/a",
  line: 1,
  isResolved: false,
  isOutdated: false,
  comments: {
    nodes: [
      { author: { login: bot }, body: "finding" },
      { author: { login: "other" }, body: "reply" },
    ],
  },
};
function command(cwd, cmd, args) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function fixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), "autofix-test-"));
  try {
    const repo = join(dir, "repo"),
      work = join(dir, "work"),
      bin = join(dir, "bin");
    mkdirSync(repo);
    mkdirSync(work);
    mkdirSync(bin);
    command(repo, "git", ["init", "-q", "-b", "feature"]);
    writeFileSync(join(repo, "base"), "base\n");
    command(repo, "git", ["add", "base"]);
    command(repo, "git", [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-qm",
      "base",
    ]);
    const sha = command(repo, "git", ["rev-parse", "HEAD"]);
    const bare = join(dir, "remote.git");
    command(dir, "git", ["init", "--bare", "-q", bare]);
    command(repo, "git", ["remote", "add", "origin", bare]);
    command(repo, "git", ["push", "-q", "origin", "HEAD:refs/heads/feature"]);
    const pr = {
      state: "OPEN",
      headRefName: "feature",
      headRefOid: sha,
      labels: { nodes: [] },
      reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread] },
    };
    const data = { pr, pulls: [{ number: 7 }], rounds: 0 };
    const fake = join(bin, "gh");
    writeFileSync(
      fake,
      `#!/usr/bin/env node\nconst fs = require('node:fs');\nconst d = JSON.parse(fs.readFileSync(process.env.FIXTURE));\nconst a = process.argv.slice(2);\nif (a[0] === 'api' && a[1] === 'graphql' && a.some(x => x.includes('query($owner'))) console.log(JSON.stringify({data:{repository:{pullRequest:d.pr}}}));\nelse if (a[0] === 'api' && a[1] === 'graphql') fs.appendFileSync(process.env.LOG, JSON.stringify(a)+'\\n');\nelse if (a[0] === 'api' && a[1].includes('/pulls')) console.log(JSON.stringify(d.pulls));\nelse if (a[0] === 'api' && a[1].includes('/comments')) console.log(d.rounds);\nelse fs.appendFileSync(process.env.LOG, JSON.stringify(a)+'\\n');\n`,
    );
    chmodSync(fake, 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FIXTURE: join(dir, "fixture.json"),
      LOG: join(dir, "log"),
      GITHUB_OUTPUT: join(dir, "output"),
      REPO: "owner/repo",
      PR: "7",
      WORK: work,
      HEAD_REF: "feature",
      HEAD_SHA: sha,
      SIGNAL_SHA: sha,
      ROUND: "1",
      DEFAULT_BRANCH: "main",
    };
    function run(mode) {
      writeFileSync(env.FIXTURE, JSON.stringify(data));
      writeFileSync(env.GITHUB_OUTPUT, "");
      const r = spawnSync("bash", [script, mode], { cwd: repo, env, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return readFileSync(env.GITHUB_OUTPUT, "utf8");
    }
    fn({ dir, repo, work, bare, sha, data, env, run });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("gate selects only current Codex findings and removes replies", () =>
  fixture(({ run, work }) => {
    assert.match(run("gate"), /action=fix/);
    const selected = JSON.parse(readFileSync(join(work, "threads.json")));
    assert.deepEqual(selected[0].comments, [{ author: bot, body: "finding" }]);
  }));
test("gate rejects stale, foreign and resolved findings", () => {
  for (const change of [
    { isOutdated: true },
    { isResolved: true },
    { comments: { nodes: [{ author: { login: "other" }, body: "x" }] } },
  ])
    fixture(({ data, run }) => {
      data.pr.reviewThreads.nodes = [{ ...thread, ...change }];
      assert.match(run("gate"), /action=none/);
    });
});
test("gate checks signal, all labels, protected paths, rounds and unique PR", () => {
  for (const [change, expected] of [
    [
      (x) => {
        x.env.SIGNAL_SHA = "different";
      },
      "none",
    ],
    [
      (x) => {
        x.data.pr.labels.nodes = Array.from({ length: 90 }, (_, i) => ({
          name: i === 79 ? "needs-human" : `label${i}`,
        }));
      },
      "none",
    ],
    [
      (x) => {
        x.data.pr.reviewThreads.nodes = [{ ...thread, path: ".github/a" }];
      },
      "needs-human",
    ],
    [
      (x) => {
        x.data.rounds = 3;
      },
      "needs-human",
    ],
    [
      (x) => {
        x.data.pulls = [];
      },
      "none",
    ],
    [
      (x) => {
        x.data.pulls = [{ number: 7 }, { number: 8 }];
      },
      "none",
    ],
  ])
    fixture((x) => {
      change(x);
      assert.match(x.run("gate"), new RegExp(`action=${expected}`));
    });
});
function patch(x, name) {
  mkdirSync(join(x.repo, name, ".."), { recursive: true });
  writeFileSync(join(x.repo, name), "change\n");
  command(x.repo, "git", ["add", "-A"]);
  writeFileSync(
    join(x.work, "autofix.patch"),
    execFileSync("git", ["diff", "--cached", "--binary"], { cwd: x.repo }),
  );
  command(x.repo, "git", ["reset", "--hard", "-q"]);
  writeFileSync(join(x.work, "threads.json"), JSON.stringify([{ id: "T1" }]));
  writeFileSync(
    join(x.work, "result.json"),
    JSON.stringify({ threads: [{ id: "T1", status: "fixed", note: "Fixed." }] }),
  );
}
test("publish refuses a newline filename that hides a protected path", () =>
  fixture((x) => {
    patch(x, "safe\n.github/hidden");
    // A protected basename after a newline must not escape the file-name check.
    assert.match(x.run("publish"), /outcome=needs-human/);
    assert.equal(command(x.repo, "git", ["rev-parse", "HEAD"]), x.sha);
  }));
test("publish pushes a normal fix, resolves the thread and requests review", () =>
  fixture((x) => {
    patch(x, "normal");
    assert.match(x.run("publish"), /outcome=rereview/);
    assert.notEqual(command(x.dir, "git", ["--git-dir", x.bare, "rev-parse", "refs/heads/feature"]), x.sha);
    const log = readFileSync(x.env.LOG, "utf8");
    assert.match(log, /resolveReviewThread/);
    assert.match(log, /@codex review/);
  }));
test("publish does not push when head moved", () =>
  fixture((x) => {
    patch(x, "normal");
    x.data.pr.headRefOid = "changed";
    assert.match(x.run("publish"), /outcome=needs-human/);
    assert.equal(command(x.dir, "git", ["--git-dir", x.bare, "rev-parse", "refs/heads/feature"]), x.sha);
  }));
test("workflow security boundaries", () => {
  const signal = readFileSync(join(root, ".github/workflows/codex-review-signal.yml"), "utf8");
  const workflow = readFileSync(join(root, ".github/workflows/codex-autofix.yml"), "utf8");
  assert.doesNotMatch(signal, /secrets\./);
  assert.match(workflow, /on:\s*\n\s*workflow_run:/);
  assert.doesNotMatch(workflow, /on:\s*\n\s*pull_request/);
  for (const text of [signal, workflow]) {
    for (const line of text.split("\n"))
      if (/\buses:/.test(line)) assert.match(line, /@[a-f0-9]{40}(?:\s|$)/);
    assert.doesNotMatch(text, /run: [^\n]*\$\{\{/);
    let runIndent = -1;
    for (const line of text.split("\n")) {
      const indent = line.length - line.trimStart().length;
      if (runIndent >= 0 && line.trim() && indent <= runIndent) runIndent = -1;
      if (runIndent >= 0) assert.doesNotMatch(line, /\$\{\{/);
      if (/^\s*run: [|>]/.test(line)) runIndent = indent;
    }
  }
  for (const job of workflow.split(/^ {2}(?=\w+:\s*$)/m))
    if (/secrets\./.test(job)) assert.match(job, /environment: codex-autofix/);
  const fix = workflow.split(/^ {2}fix:\s*$/m)[1].split(/^ {2}publish:\s*$/m)[0];
  assert.doesNotMatch(fix, /github\.token|CODEX_AUTOFIX_PUSH_TOKEN/);
});
