import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
      { author: { login: bot, __typename: "Bot" }, body: "finding" },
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
      baseRefName: "main",
      headRefName: "feature",
      headRefOid: sha,
      labels: { nodes: [] },
      reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [thread] },
    };
    const data = {
      pr,
      pulls: [{ number: 7 }],
      rounds: 0,
      jobs: [{ name: "signal", conclusion: "success" }],
      files: [],
      changedFiles: 0,
    };
    const fake = join(bin, "gh");
    writeFileSync(
      fake,
      `#!/usr/bin/env node\nconst fs = require('node:fs');\nconst d = JSON.parse(fs.readFileSync(process.env.FIXTURE));\nconst a = process.argv.slice(2);\nif (a[0] === 'api' && a[1] === 'graphql' && a.some(x => x.includes('query($owner'))) console.log(JSON.stringify({data:{repository:{pullRequest:d.pr}}}));\nelse if (a[0] === 'api' && a[1] === 'graphql') fs.appendFileSync(process.env.LOG, JSON.stringify(a)+'\\n');\nelse if (a[0] === 'api' && a[1].includes('/actions/runs/')) console.log(JSON.stringify([{jobs:d.jobs}]));\nelse if (a[0] === 'api' && a[1].includes('/pulls/7/files')) console.log(JSON.stringify([d.files]));\nelse if (a[0] === 'api' && a[1].includes('/pulls/7')) console.log(JSON.stringify({changed_files:d.changedFiles,head:{sha:d.pr.headRefOid}}));\nelse if (a[0] === 'api' && a[1].includes('/pulls')) console.log(JSON.stringify(d.pulls));\nelse if (a[0] === 'api' && a[1].includes('/comments')) console.log(d.comments ? d.comments.filter(x => x.startsWith(process.env.ROUND_PREFIX)).length : d.rounds);\nelse fs.appendFileSync(process.env.LOG, JSON.stringify(a)+'\\n');\n`,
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
      FIX_DIR: work,
      HEAD_REF: "feature",
      HEAD_SHA: sha,
      SIGNAL_SHA: sha,
      SIGNAL_RUN_ID: "123",
      ROUND: "1",
      DEFAULT_BRANCH: "main",
    };
    writeFileSync(env.LOG, "");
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
    const output = x.run("publish");
    assert.match(output, /outcome=rereview/);
    assert.match(output, new RegExp(`pushed_sha=${command(x.repo, "git", ["rev-parse", "HEAD"])}`));
    assert.notEqual(command(x.dir, "git", ["--git-dir", x.bare, "rev-parse", "refs/heads/feature"]), x.sha);
    const log = readFileSync(x.env.LOG, "utf8");
    assert.match(log, /resolveReviewThread/);
    assert.match(log, /@codex review/);
  }));
test("publish does not push when head moved", () =>
  fixture((x) => {
    patch(x, "normal");
    x.data.pr.headRefOid = "changed";
    assert.match(x.run("publish"), /outcome=none/);
    assert.equal(command(x.dir, "git", ["--git-dir", x.bare, "rev-parse", "refs/heads/feature"]), x.sha);
  }));
test("gate requires a bot and the default base", () => {
  fixture((x) => {
    x.data.pr.reviewThreads.nodes = [
      { ...thread, comments: { nodes: [{ author: { login: bot, __typename: "User" }, body: "x" }] } },
    ];
    assert.match(x.run("gate"), /action=none/);
  });
  fixture((x) => {
    x.data.pr.baseRefName = "other";
    assert.match(x.run("gate"), /action=none/);
  });
});
test("publish refuses protected paths regardless of case or depth", () => {
  for (const name of ["package.json", "PKG/CLAUDE.LOCAL.MD", "nested/vitest.config.ts"])
    fixture((x) => {
      patch(x, name);
      assert.match(x.run("publish"), /outcome=needs-human/);
    });
});
test("publish ignores injected thread IDs and sanitizes notes", () =>
  fixture((x) => {
    patch(x, "normal");
    writeFileSync(join(x.work, "threads.json"), JSON.stringify([{ id: "T2" }]));
    writeFileSync(
      join(x.work, "result.json"),
      JSON.stringify({ threads: [{ id: "T2", status: "not_fixed", note: "@".repeat(1200) }] }),
    );
    assert.match(x.run("publish"), /outcome=needs-human/);
    assert.ok(!readFileSync(x.env.LOG, "utf8").includes("T2"));
  }));
test("publish ignores an unknown answer even when a valid answer is present", () =>
  fixture((x) => {
    patch(x, "normal");
    writeFileSync(
      join(x.work, "result.json"),
      JSON.stringify({
        threads: [
          { id: "T1", status: "not_fixed", note: "Known" },
          { id: "UNKNOWN", status: "not_fixed", note: "Unknown" },
        ],
      }),
    );
    assert.match(x.run("publish"), /outcome=needs-human/);
    const log = readFileSync(x.env.LOG, "utf8");
    assert.match(log, /T1/);
    assert.doesNotMatch(log, /UNKNOWN/);
  }));
test("publish stops for a label, a closed PR, and the default head", () => {
  for (const change of [
    (x) => {
      x.data.pr.labels.nodes = [{ name: "needs-human" }];
    },
    (x) => {
      x.data.pr.state = "CLOSED";
    },
    (x) => {
      x.env.HEAD_REF = "main";
    },
  ])
    fixture((x) => {
      patch(x, "normal");
      change(x);
      assert.match(x.run("publish"), /outcome=(none|needs-human)/);
      assert.equal(command(x.repo, "git", ["rev-parse", "HEAD"]), x.sha);
    });
});
test("publish rejects a symbolic link", () =>
  fixture((x) => {
    patch(x, "normal");
    symlinkSync("base", join(x.repo, "link"));
    command(x.repo, "git", ["add", "link"]);
    writeFileSync(
      join(x.work, "autofix.patch"),
      execFileSync("git", ["diff", "--cached", "--binary"], { cwd: x.repo }),
    );
    command(x.repo, "git", ["reset", "--hard", "-q"]);
    assert.match(x.run("publish"), /outcome=needs-human/);
  }));
test("publish sanitizes and limits notes", () =>
  fixture((x) => {
    patch(x, "normal");
    writeFileSync(
      join(x.work, "result.json"),
      JSON.stringify({ threads: [{ id: "T1", status: "not_fixed", note: "@".repeat(1200) }] }),
    );
    assert.match(x.run("publish"), /outcome=needs-human/);
    const args = readFileSync(x.env.LOG, "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse)
      .find((a) => a.some((v) => v.includes("addPullRequestReviewThreadReply")));
    const body = args.find((v) => v.startsWith("body="));
    assert.ok(!body.includes("@"));
    assert.equal(body.split(": ")[1].length, 1000);
  }));
test("gate counts the actual review request posted by publish", () =>
  fixture((x) => {
    patch(x, "normal");
    assert.match(x.run("publish"), /outcome=rereview/);
    const args = readFileSync(x.env.LOG, "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse)
      .find((a) => a[0] === "pr" && a[1] === "comment");
    x.data.comments = [args[args.indexOf("--body") + 1]];
    x.data.pr.headRefOid = x.env.SIGNAL_SHA = command(x.repo, "git", ["rev-parse", "HEAD"]);
    assert.match(x.run("gate"), /round=2/);
  }));
test("workflow security boundaries", () => {
  const signal = readFileSync(join(root, ".github/workflows/codex-review-signal.yml"), "utf8");
  const workflow = readFileSync(join(root, ".github/workflows/codex-autofix.yml"), "utf8");
  assert.doesNotMatch(signal, /secrets\./);
  assert.match(workflow, /on:\s*\n\s*workflow_run:/);
  for (const [text, expected] of [
    [workflow, ["workflow_run"]],
    [signal, ["pull_request_review", "pull_request_review_comment"]],
  ]) {
    const triggers = text.split(/^on:\s*$/m)[1].split(/^\S/m)[0];
    assert.deepEqual(
      [...triggers.matchAll(/^ {2}([\w]+):/gm)].map((m) => m[1]),
      expected,
    );
  }
  assert.match(workflow, /environment: codex-autofix-push/);
  assert.match(workflow, /if: needs\.fix\.result == 'success' && vars\.CODEX_AUTOFIX_ENABLED == 'true'/);
  assert.match(
    workflow,
    /head_repository\.full_name == github\.repository && github\.event\.workflow_run\.head_branch != ''/,
  );
  assert.match(workflow, /format\('run-\{0\}', github\.run_id\)/);
  assert.match(signal, /github\.event\.sender\.type == 'Bot'/);
  assert.match(workflow, /path: \${{ runner\.temp }}\/autofix-fix/);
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
    if (/secrets\./.test(job)) assert.match(job, /environment: codex-autofix(?:-push)?/);
  const fix = workflow.split(/^ {2}fix:\s*$/m)[1].split(/^ {2}publish:\s*$/m)[0];
  assert.doesNotMatch(fix, /github\.token|CODEX_AUTOFIX_PUSH_TOKEN/);
});

test("gate requires the signal job itself to succeed", () => {
  for (const jobs of [
    [],
    [{ name: "signal", conclusion: "skipped" }],
    [{ name: "other", conclusion: "success" }],
  ])
    fixture((x) => {
      x.data.jobs = jobs;
      assert.match(x.run("gate"), /action=none/);
    });
});
test("gate stops for agent files including old names and incomplete file lists", () => {
  for (const file of [
    { filename: "nested/.AGENTS/a" },
    { filename: "safe", previous_filename: "nested/CLAUDE.local.md" },
  ])
    fixture((x) => {
      x.data.files = [file];
      x.data.changedFiles = 1;
      assert.match(x.run("gate"), /action=needs-human/);
    });
  fixture((x) => {
    x.data.changedFiles = 1;
    assert.match(x.run("gate"), /action=needs-human/);
  });
});
test("duplicate answers are unanswered and cannot push or reply", () => {
  for (const status of ["fixed", "not_fixed"])
    fixture((x) => {
      patch(x, "normal");
      writeFileSync(
        join(x.work, "result.json"),
        JSON.stringify({
          threads: [
            { id: "T1", status: "fixed", note: "one" },
            { id: "T1", status, note: "two" },
          ],
        }),
      );
      assert.match(x.run("publish"), /no answer for 1 finding/);
      assert.equal(command(x.repo, "git", ["rev-parse", "HEAD"]), x.sha);
      assert.doesNotMatch(
        readFileSync(x.env.LOG, "utf8"),
        /resolveReviewThread|addPullRequestReviewThreadReply/,
      );
    });
});
test("workflow checks signal job and rechecks the judged head before reporting", () => {
  const workflow = readFileSync(join(root, ".github/workflows/codex-autofix.yml"), "utf8");
  assert.match(workflow, /actions: read/);
  assert.match(workflow, /SIGNAL_RUN_ID: \${{ github.event.workflow_run.id }}/);
  const report = workflow.split(/^ {2}report:\s*$/m)[1];
  assert.match(report, /HEAD_SHA: \${{ needs.gate.outputs.head_sha }}/);
  assert.match(report, /PUSHED_SHA: \${{ needs.publish.outputs.pushed_sha }}/);
  assert.match(report, /current_head.*HEAD_SHA.*PUSHED_SHA/s);
  assert.match(report, /gh api[^\n]+pulls\/\$PR/);
  assert.ok(report.indexOf('"$HEAD_SHA"') < report.indexOf("gh label create"));
});
test("signal and autofix serialize only Codex review runs by branch", () => {
  const signal = readFileSync(join(root, ".github/workflows/codex-review-signal.yml"), "utf8");
  const workflow = readFileSync(join(root, ".github/workflows/codex-autofix.yml"), "utf8");
  assert.match(
    signal,
    /run-name:.*github\.event\.sender\.login.*Codex review.*github\.event\.sender\.type.*Bot/s,
  );
  assert.match(workflow, /display_title == 'Codex review'/);
  assert.match(
    workflow.match(/ {2}gate:\n {4}if:([\s\S]*?) {4}runs-on:/)?.[1] ?? "",
    /display_title == 'Codex review'/,
  );
  assert.match(workflow, /format\('run-\{0\}', github\.run_id\)/);
  assert.match(workflow, /SIGNAL_RUN_ID: \$\{\{ github\.event\.workflow_run\.id \}\}/);
  assert.match(readFileSync(script, "utf8"), /select\(\.name == "signal" and \.conclusion == "success"\)/);
});
