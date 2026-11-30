// Tests for council.mjs. No real API calls: a local HTTP server stands in for OpenRouter.
// Run: node --test tests/test_council.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, "skills", "llm-council", "scripts", "council.mjs");

// Preference order the fake reviewers use, best first.
const PREFERENCE = ["openai/gpt-5.6-terra", "google/gemini-3.1-pro-preview", "x-ai/grok-4.5",
  "anthropic/claude-fable-5", "anthropic/claude-opus-4.8"];

// Every folder a test makes is remembered and removed when the file ends (pass or fail), after
// stopping any process the fake Codex left behind (its pid and its grandchild's pid are on disk).
const MADE = new Set();
function tmpDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "llm-council-test-"));
  MADE.add(d);
  return d;
}
function stopLeftovers() {
  if (!MADE.size) return;
  const pids = [];
  for (const d of MADE) {
    for (const [name, group] of [["codex.pid", true], ["grandchild.pid", false]]) {
      let pid;
      try { pid = Number(fs.readFileSync(path.join(d, name), "utf8")); } catch { continue; }
      if (!pid) continue;
      pids.push(pid);
      // The fake Codex is a group leader (cross-review starts it detached): kill the whole group.
      if (group && process.platform !== "win32") { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }
      try { process.kill(pid, "SIGKILL"); } catch { /* gone */ }
    }
  }
  if (process.env.LLM_COUNCIL_TEST_PIDLOG) fs.writeFileSync(process.env.LLM_COUNCIL_TEST_PIDLOG, pids.join("\n"));
  for (const d of MADE) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  MADE.clear();
}
after(stopLeftovers);
process.on("exit", stopLeftovers); // also when the run is interrupted

// Labels in a review prompt, ordered by PREFERENCE (best first).
function preferredLabels(body) {
  const user = body.messages[1].content;
  const labels = [...user.matchAll(/### Answer ([A-Z])\nANSWER FROM (\S+)/g)]
    .map(m => ({ label: m[1], model: m[2] }));
  labels.sort((a, b) => PREFERENCE.indexOf(a.model) - PREFERENCE.indexOf(b.model));
  return labels.map(l => l.label);
}
const isReview = body => body.messages[0].content.includes("impartial reviewer");
const isChairman = body => body.messages[0].content.includes("Chairman");
const reply = (content, extra = {}) => ({
  status: 200,
  body: { choices: [{ message: { content }, ...extra }], usage: { cost: 0.01, total_tokens: 100 } },
});

// Fake OpenRouter. `behavior(model, body)` may return {status, body} to override the normal reply.
async function startServer(behavior = () => null) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push({ headers: req.headers, body });
      const override = behavior(body.model, body);
      if (override?.hang) return; // never answers
      if (override) {
        res.writeHead(override.status, { "Content-Type": "application/json" });
        return res.end(JSON.stringify(override.body));
      }
      const system = body.messages[0].content;
      let content;
      if (system.includes("impartial reviewer")) {
        // Map each label to the model named in its answer, then rank by PREFERENCE.
        content = JSON.stringify({ ranking: preferredLabels(body), assessments: {} });
      } else if (system.includes("Chairman")) {
        content = "FINAL SYNTHESIS";
      } else {
        content = `ANSWER FROM ${body.model}`;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ message: { content } }],
        usage: { cost: 0.01, total_tokens: 100 },
      }));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/chat/completions`;
  return { url, requests, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

function run(args, env, input, { onSpawn } = {}) {
  return new Promise(resolve => {
    const home = env.HOME || tmpDir();
    const clean = { PATH: process.env.PATH, HOME: home, ...env };
    const child = execFile(process.execPath, [SCRIPT, ...args], { env: clean, timeout: 30000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? err.signal) : 0, stdout, stderr });
    });
    child.stdin.end(input ?? "");
    if (onSpawn) onSpawn(child);
  });
}
// A user config that makes retries of 429/5xx fast in tests.
function fastRetryDir(extra = {}) {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ retry_delay_ms: 10, ...extra }));
  return dir;
}
const sessionText = dir => fs.readdirSync(path.join(dir, "sessions"))
  .map(f => fs.readFileSync(path.join(dir, "sessions", f), "utf8")).join("\n");

const TWO = { LLM_COUNCIL_MODELS: "openai/gpt-5.6-terra,x-ai/grok-4.5", LLM_COUNCIL_CHAIRMAN: "c/chair" };

test("dry run completes, prints the result and writes a transcript", async () => {
  const dir = tmpDir();
  const r = await run(["--dry-run", "Is this a test?"], { LLM_COUNCIL_DIR: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /## Council final answer/);
  assert.match(r.stdout, /\| # \| Model \| Answer \| Mean position \|/);
  const files = fs.readdirSync(path.join(dir, "sessions"));
  assert.equal(files.length, 1);
  assert.match(files[0], /is-this-a-test-[0-9a-f]{8}\.md$/);
});

test("no API key: exit code 2 with setup instructions", async () => {
  const r = await run(["hello"], { LLM_COUNCIL_DIR: tmpDir() });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /no OpenRouter API key found/);
  assert.match(r.stderr, /OPENROUTER_API_KEY/);
});

test("no question: exit code 1 with usage", async () => {
  const r = await run([], { LLM_COUNCIL_DIR: tmpDir() });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /Usage:/);
});

test("full run against a fake OpenRouter: 3 stages, ranking, cost", async () => {
  const srv = await startServer();
  const dir = tmpDir();
  const r = await run(["Which is best?"], {
    LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "test-key",
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  // 4 answers + 4 reviews + 1 chairman
  assert.equal(srv.requests.length, 9);
  assert.equal(srv.requests[0].headers.authorization, "Bearer test-key");
  assert.match(r.stdout, /FINAL SYNTHESIS/);
  const rows = r.stdout.split("\n").filter(l => /^\| \d/.test(l));
  assert.equal(rows.length, 4);
  assert.match(rows[0], /\| 1 \| openai\/gpt-5\.6-terra \| [A-D] \| 1\.00 \|/);
  assert.match(rows[3], /anthropic\/claude-fable-5 \| [A-D] \| 4\.00 \|/);
  assert.match(r.stdout, /Cost: US\$ 0\.0900 \| Tokens: 900/);
  const transcript = fs.readFileSync(path.join(dir, "sessions", fs.readdirSync(path.join(dir, "sessions"))[0]), "utf8");
  assert.match(transcript, /ANSWER FROM x-ai\/grok-4\.5/);
});

test("API key is read from <LLM_COUNCIL_DIR>/.env", async () => {
  const srv = await startServer();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, ".env"), "OPENROUTER_API_KEY=file-key\n");
  const r = await run(["q"], { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(srv.requests[0].headers.authorization, "Bearer file-key");
});

test("a model that returns 404 is replaced by its fallback", async () => {
  const srv = await startServer(model =>
    model === "anthropic/claude-fable-5" ? { status: 404, body: { error: { message: "No endpoints found" } } } : null);
  const r = await run(["q"], {
    LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /using fallback anthropic\/claude-opus-4\.8/);
  assert.match(r.stdout, /anthropic\/claude-opus-4\.8/);
});

test("fewer than 2 answers: exit code 3", async () => {
  const srv = await startServer(model =>
    model !== "x-ai/grok-4.5" ? { status: 402, body: { error: { message: "Insufficient credits" } } } : null);
  const dir = tmpDir();
  const r = await run(["q"], {
    LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
  });
  await srv.close();
  assert.equal(r.code, 3);
  assert.match(r.stderr, /fewer than 2 members answered/);
  // The one paid answer is kept in a transcript, and its path is printed.
  assert.match(sessionText(dir), /ANSWER FROM x-ai\/grok-4\.5/);
  assert.match(sessionText(dir), /Insufficient credits/);
  assert.match(r.stderr, /Partial transcript: .+\.md/);
});

test("user config file and env vars override the defaults", async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ temperature: 0.2, max_tokens: { review: 500 } }));
  const r = await run(["--show-config"], {
    LLM_COUNCIL_DIR: dir, LLM_COUNCIL_MODELS: "a/one, b/two", LLM_COUNCIL_CHAIRMAN: "c/three",
  });
  assert.equal(r.code, 0, r.stderr);
  const cfg = JSON.parse(r.stdout);
  assert.deepEqual(cfg.council, [{ model: "a/one" }, { model: "b/two" }]);
  assert.deepEqual(cfg.chairman, { model: "c/three" });
  assert.equal(cfg.temperature, 0.2);
  assert.deepEqual(cfg.max_tokens, { answer: 8000, review: 500, final: 12000 });
});

test("a council with one model is rejected: exit code 1", async () => {
  const r = await run(["--show-config"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_MODELS: "a/one" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /at least 2 council models/);
});

test("chairman failure still prints the ranking and writes the transcript", async () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ retry_delay_ms: 10 }));
  const srv = await startServer(model =>
    model === "c/chair" ? { status: 500, body: { error: { message: "boom" } } } : null);
  const r = await run(["q"], {
    LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
    LLM_COUNCIL_MODELS: "openai/gpt-5.6-terra,x-ai/grok-4.5", LLM_COUNCIL_CHAIRMAN: "c/chair",
  });
  await srv.close();
  // No final answer is a failure (exit 5), but the ranking and the transcript are still delivered.
  assert.equal(r.code, 5, r.stderr);
  assert.match(r.stdout, /Chairman unavailable/);
  assert.match(r.stdout, /\| 1 \| openai\/gpt-5\.6-terra \|/);
  assert.equal(fs.readdirSync(path.join(dir, "sessions")).length, 1);
});

// ---------- Round-2 audit regressions ----------

test("--question-file reads the question from a file, with shell characters kept literally", async () => {
  const srv = await startServer();
  const dir = tmpDir();
  const q = 'Is `echo $(whoami)` safe? Say "no".\nSecond line.';
  const qf = path.join(dir, "question.txt");
  fs.writeFileSync(qf, q);
  const r = await run(["--question-file", qf], {
    LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(srv.requests[0].body.messages[1].content, q);
});

test("--question-file - reads the question from stdin", async () => {
  const srv = await startServer();
  const q = "From stdin: $HOME and `id`";
  const r = await run(["--question-file", "-"], {
    LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
  }, q);
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(srv.requests[0].body.messages[1].content, q);
});

test("SKILL.md never tells Claude to put the question inside a shell command", () => {
  const skill = fs.readFileSync(path.join(ROOT, "skills", "llm-council", "SKILL.md"), "utf8");
  assert.doesNotMatch(skill, /council\.mjs" "the user's question"/);
  assert.match(skill, /--question-file/);
});

test("an incomplete ballot is ignored and the valid count is shown", async () => {
  const srv = await startServer((model, body) => {
    if (!isReview(body)) return null;
    const best = preferredLabels(body);
    // grok ranks only its own answer: an incomplete ballot.
    if (model === "x-ai/grok-4.5") return reply(JSON.stringify({ ranking: [best[1]] }));
    return null;
  });
  const r = await run(["q"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  const rows = r.stdout.split("\n").filter(l => /^\| \d/.test(l));
  assert.match(rows[0], /openai\/gpt-5\.6-terra \| [AB] \| 1\.00 \|/);
  assert.match(rows[1], /x-ai\/grok-4\.5 \| [AB] \| 2\.00 \|/);
  assert.match(r.stdout, /Valid rankings: 1 of 2 reviews/);
});

test("a ballot with a repeated label is ignored", async () => {
  const srv = await startServer((model, body) => {
    if (!isReview(body)) return null;
    const best = preferredLabels(body);
    if (model === "x-ai/grok-4.5") return reply(JSON.stringify({ ranking: [best[1], best[1]] }));
    return null;
  });
  const r = await run(["q"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /x-ai\/grok-4\.5 \| [AB] \| 2\.00 \|/);
  assert.match(r.stdout, /Valid rankings: 1 of 2 reviews/);
});

test("no valid ballot: the ranking is reported as unavailable, not numbered", async () => {
  const srv = await startServer((model, body) => isReview(body) ? reply("I liked them all.") : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Ranking unavailable: 0 of 2 reviews gave a complete ranking/);
  assert.equal(r.stdout.split("\n").filter(l => /^\| \d/.test(l)).length, 0);
});

test("concurrent runs of the same question never overwrite each other's transcript", async () => {
  const srv = await startServer();
  const dir = tmpDir();
  const env = { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO };
  const results = await Promise.all([1, 2, 3, 4].map(() => run(["same question"], env)));
  await srv.close();
  for (const r of results) assert.equal(r.code, 0, r.stderr);
  const files = fs.readdirSync(path.join(dir, "sessions"));
  assert.equal(files.length, 4);
  const printed = results.map(r => r.stdout.match(/Full transcript: (.+)$/m)[1]);
  assert.equal(new Set(printed).size, 4);
  for (const p of printed) assert.ok(fs.existsSync(p), p);
});

test("an unusable transcript folder stops the run before any paid call", async () => {
  const srv = await startServer();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "sessions"), "not a folder");
  const r = await run(["q"], { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 4, r.stderr);
  assert.match(r.stderr, /cannot save transcripts/);
  assert.equal(srv.requests.length, 0);
});

test("a transcript write that fails at the end still prints the answer and the cost",
  { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const dir = tmpDir();
  const sessions = path.join(dir, "sessions");
  fs.mkdirSync(sessions);
  const srv = await startServer((model, body) => {
    // The folder and the transcript saved so far become read-only while the chairman is working.
    if (isChairman(body)) {
      for (const f of fs.readdirSync(sessions)) fs.chmodSync(path.join(sessions, f), 0o400);
      fs.chmodSync(sessions, 0o500);
    }
    return null;
  });
  const r = await run(["q"], { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  if (fs.existsSync(sessions)) fs.chmodSync(sessions, 0o700);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /FINAL SYNTHESIS/);
  assert.match(r.stdout, /Cost: US\$ 0\.0500/);
  assert.match(r.stdout, /Transcript not saved:/);
});

test("a chairman answer cut off by the token limit is flagged", async () => {
  const srv = await startServer((model, body) =>
    isChairman(body) ? reply("FINAL SYNTHESIS, half of it", { finish_reason: "length" }) : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /cut off at the output token limit/);
  assert.match(r.stderr, /c\/chair.*cut off/);
});

test("a member answer cut off by the token limit is marked before review", async () => {
  const srv = await startServer((model, body) =>
    model === "x-ai/grok-4.5" && !isReview(body) && !isChairman(body)
      ? reply("ANSWER FROM x-ai/grok-4.5 partial", { finish_reason: "length" }) : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  const review = srv.requests.find(q => isReview(q.body));
  assert.match(review.body.messages[1].content, /partial\n\n\[This answer was cut off at the output token limit\.\]/);
  assert.match(r.stderr, /x-ai\/grok-4\.5.*cut off/);
});

// ---------- cross-review: council + Codex on the same text ----------

const CROSS = path.join(ROOT, "skills", "cross-review", "scripts", "cross-review.mjs");
const FAKE_CODEX = `
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
const dir = process.env.FAKE_CODEX_DIR;
const args = process.argv.slice(2);
const mode = process.env.FAKE_CODEX_MODE;
let input = "";
process.stdin.on("data", d => (input += d));
process.stdin.on("end", () => {
  fs.writeFileSync(path.join(dir, "stdin.txt"), input);
  fs.writeFileSync(path.join(dir, "cwd.txt"), process.cwd());
  fs.writeFileSync(path.join(dir, "args.json"), JSON.stringify(args));
  fs.writeFileSync(path.join(dir, "codex.pid"), String(process.pid));
  if (mode === "hang") {
    // A grandchild that keeps the pipes open (like \`sleep 20 &\`), and a codex that never ends.
    const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit" });
    fs.writeFileSync(path.join(dir, "grandchild.pid"), String(g.pid));
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === "orphan") {
    // Codex exits at once, but leaves a grandchild that keeps the pipes open.
    const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "inherit" });
    fs.writeFileSync(path.join(dir, "grandchild.pid"), String(g.pid));
    process.exit(0);
  }
  if (mode === "sigkill") process.kill(process.pid, "SIGKILL");
  if (mode === "empty") process.exit(0);
  if (process.env.FAKE_CODEX_FAIL) { process.stderr.write("codex: not logged in\\n"); process.exit(3); }
  const o = args.indexOf("-o");
  fs.writeFileSync(args[o + 1], "CODEX FINDINGS: the rollback step is missing (high)");
  process.stdout.write("progress noise\\n");
});
`;

function fakeCodex() {
  const dir = tmpDir();
  const file = path.join(dir, "codex.mjs");
  fs.writeFileSync(file, FAKE_CODEX);
  return { dir, file, called: () => fs.existsSync(path.join(dir, "args.json")),
    args: () => JSON.parse(fs.readFileSync(path.join(dir, "args.json"), "utf8")),
    stdin: () => fs.readFileSync(path.join(dir, "stdin.txt"), "utf8"),
    cwd: () => fs.readFileSync(path.join(dir, "cwd.txt"), "utf8") };
}

// Never passes the caller's OPENROUTER_API_KEY or Codex settings: only PATH, HOME and `env`.
function cross(args, env, input, { cwd, onSpawn } = {}) {
  return new Promise(resolve => {
    const clean = { PATH: process.env.PATH, HOME: env.HOME || tmpDir(), ...env };
    if (IS_WIN) clean.SystemRoot = process.env.SystemRoot;
    const child = execFile(process.execPath, [CROSS, ...args], { env: clean, cwd, timeout: 60000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? err.signal) : 0, stdout, stderr });
    });
    child.stdin.end(input ?? "");
    if (onSpawn) onSpawn(child);
  });
}
const IS_WIN = process.platform === "win32";
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (cond, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (cond()) return true;
  return false;
};

function planFile(text = "Plan: migrate the users table on Friday night. Option B: wait for Monday. Is A best?") {
  const f = path.join(tmpDir(), "plan.md");
  fs.writeFileSync(f, text);
  return f;
}

test("cross-review without the codex CLI runs the council alone and says so", async () => {
  const dir = tmpDir();
  const r = await cross(["--dry-run", "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: dir, CROSS_REVIEW_CODEX: path.join(dir, "no-such-codex"),
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /## Council final answer/);
  assert.match(r.stdout, /Codex is not installed: this is a council-only review/);
  assert.match(r.stdout, /- Codex: not installed/);
  assert.match(r.stdout, /- Council: ok/);
  const files = fs.readdirSync(path.join(dir, "sessions"));
  assert.ok(files.some(f => /-cross-review-[0-9a-f]{8}\.md$/.test(f)), files.join(","));
});

test("cross-review sends the same text to the council and to a read-only Codex, in parallel", async () => {
  const srv = await startServer();
  const fc = fakeCodex();
  const plan = 'Run `rm -rf $(pwd)/build` then deploy. Say "go" or "no".';
  const r = await cross(["--plan-file", planFile(plan)], {
    LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
    CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  const councilText = srv.requests[0].body.messages[1].content;
  assert.equal(fc.stdin(), councilText, "both reviewers got the same prompt");
  assert.ok(councilText.includes(plan), "the plan is passed literally, shell characters included");
  const args = fc.args();
  assert.deepEqual(args.slice(0, 3), ["exec", "-s", "read-only"]);
  assert.equal(args[args.length - 1], "-", "Codex reads the plan from stdin, not from its command line");
  assert.ok(!args.some(a => a.includes("rm -rf")), "the plan is never on Codex's command line");
  assert.match(r.stdout, /FINAL SYNTHESIS/);
  assert.match(r.stdout, /CODEX FINDINGS: the rollback step is missing \(high\)/);
  assert.doesNotMatch(r.stdout, /progress noise/, "the -o last message is used, not Codex's stdout");
  assert.match(r.stdout, /- Council: ok\n- Codex: ok/);
});

test("cross-review --no-codex never starts Codex", async () => {
  const fc = fakeCodex();
  const r = await cross(["--dry-run", "--no-codex", "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fc.called(), false);
  assert.match(r.stdout, /- Codex: skipped \(--no-codex\)/);
});

test("cross-review --dry-run does not run Codex either", async () => {
  const fc = fakeCodex();
  const r = await cross(["--dry-run", "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
  });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fc.called(), false);
  assert.match(r.stdout, /\[dry-run\] Would run: codex exec -s read-only/);
});

test("cross-review: Codex fails, the council answer is still delivered with Codex's real error", async () => {
  const srv = await startServer();
  const fc = fakeCodex();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
    CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir, FAKE_CODEX_FAIL: "1",
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /FINAL SYNTHESIS/);
  assert.match(r.stdout, /- Codex: failed \(exit 3\)/);
  assert.match(r.stdout, /codex: not logged in/);
});

test("cross-review: no reviewer answers -> exit 5 with both errors", async () => {
  const fc = fakeCodex();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir, FAKE_CODEX_FAIL: "1",
  });
  assert.equal(r.code, 5);
  assert.match(r.stdout, /no OpenRouter API key found/);
  assert.match(r.stdout, /- Council: failed \(exit 2\)/);
  assert.match(r.stdout, /- Codex: failed \(exit 3\)/);
});

test("cross-review: plan from stdin; bad arguments exit 1", async () => {
  const r = await cross(["--dry-run", "--no-codex", "--plan-file", "-"], { LLM_COUNCIL_DIR: tmpDir() }, "Plan from stdin");
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /the plan from stdin \(15 chars\)/);
  assert.equal((await cross([], { LLM_COUNCIL_DIR: tmpDir() })).code, 1);
  assert.equal((await cross(["--plan-file", planFile(""), "--dry-run"], { LLM_COUNCIL_DIR: tmpDir() })).code, 1);
  assert.equal((await cross(["--bogus"], { LLM_COUNCIL_DIR: tmpDir() })).code, 1);
});

test("cross-review SKILL.md passes the plan by file, never inside a shell command", () => {
  const skill = fs.readFileSync(path.join(ROOT, "skills", "cross-review", "SKILL.md"), "utf8");
  assert.match(skill, /^name: cross-review$/m);
  assert.match(skill, /--plan-file/);
  assert.match(skill, /\| Finding \| Found by/);
  // The Bash tool's foreground limit is 600000 ms; a run can take longer, so it goes to the background.
  assert.match(skill, /run_in_background/);
  for (const m of skill.matchAll(/(\d{6,}) ?ms/g)) assert.ok(Number(m[1]) <= 600000, m[0]);
});

// ---------- cross-review: process handling (no network: the council has no API key and fails fast) ----------

test("cross-review: a Codex timeout kills its grandchildren and returns on time", async () => {
  const fc = fakeCodex();
  const t0 = Date.now();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
    FAKE_CODEX_MODE: "hang", CROSS_REVIEW_TIMEOUT_MS: "1500",
  });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 12000, `returned after ${elapsed} ms`);
  assert.equal(r.code, 5);
  assert.match(r.stdout, /- Codex: timed out after 1\.5 s/);
  const pid = Number(fs.readFileSync(path.join(fc.dir, "grandchild.pid"), "utf8"));
  assert.ok(await waitFor(() => !alive(pid), 5000), "the grandchild was killed too");
});

test("cross-review: a relative --cd is resolved once (cwd and -C agree)", async () => {
  const fc = fakeCodex();
  const parent = tmpDir();
  fs.mkdirSync(path.join(parent, "sub"));
  const r = await cross(["--cd", "sub", "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
  }, "", { cwd: parent });
  assert.equal(r.code, 0, r.stderr);
  const args = fc.args();
  const cdArg = args[args.indexOf("-C") + 1];
  const want = fs.realpathSync(path.join(parent, "sub"));
  assert.ok(path.isAbsolute(cdArg), cdArg);
  assert.equal(fs.realpathSync(cdArg), want);
  assert.equal(fs.realpathSync(fc.cwd()), want);
});

test("cross-review: Codex killed by a signal is reported as such, not as exit 1",
  { skip: IS_WIN }, async () => {
  const fc = fakeCodex();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir, FAKE_CODEX_MODE: "sigkill",
  });
  assert.equal(r.code, 5);
  assert.match(r.stdout, /- Codex: killed by SIGKILL/);
});

test("cross-review: Codex exit 0 with no text is 'answered with no text'", async () => {
  const fc = fakeCodex();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir, FAKE_CODEX_MODE: "empty",
  });
  assert.equal(r.code, 5);
  assert.match(r.stdout, /- Codex: answered with no text/);
});

test("cross-review: a non-executable `codex` on PATH is not used", { skip: IS_WIN }, async () => {
  const bin = tmpDir();
  fs.writeFileSync(path.join(bin, "codex"), "#!/bin/sh\necho hi\n", { mode: 0o644 });
  // PATH holds only this folder, so a real codex can never be found; --dry-run never starts one anyway.
  const r = await cross(["--dry-run", "--plan-file", planFile()], { LLM_COUNCIL_DIR: tmpDir(), PATH: bin });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /- Codex: not installed/);
});

test("cross-review: each council transcript is named after the plan", async () => {
  const dir = tmpDir();
  const r = await cross(["--dry-run", "--no-codex", "--plan-file", planFile("Ship the billing v2 rollout\nDetails...")],
    { LLM_COUNCIL_DIR: dir });
  assert.equal(r.code, 0, r.stderr);
  const files = fs.readdirSync(path.join(dir, "sessions"));
  assert.ok(files.some(f => /plan-review-ship-the-billing-v2-rollout/.test(f)), files.join(","));
});

test("cross-review: SIGTERM removes the temp folder with the plan and stops Codex", { skip: IS_WIN }, async () => {
  const fc = fakeCodex();
  const tmp = tmpDir();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
    FAKE_CODEX_MODE: "hang", TMPDIR: tmp,
  }, "", { onSpawn: async child => {
    await waitFor(() => fs.existsSync(path.join(fc.dir, "grandchild.pid")));
    child.kill("SIGTERM");
  } });
  assert.equal(r.code, 143);
  assert.deepEqual(fs.readdirSync(tmp).filter(f => f.startsWith("cross-review-")), []);
  const pid = Number(fs.readFileSync(path.join(fc.dir, "grandchild.pid"), "utf8"));
  assert.ok(await waitFor(() => !alive(pid), 5000), "Codex's grandchild was stopped");
});

test("cross-review: a .cmd codex gets paths with % ! & and spaces literally (Windows)",
  { skip: !IS_WIN }, async () => {
  const fc = fakeCodex();
  const shim = path.join(fc.dir, "codex.cmd");
  fs.writeFileSync(shim, `@"${process.execPath}" "%~dp0codex.mjs" %*\r\n`);
  const cd = path.join(tmpDir(), "a b&c %PATH% !x! (1)");
  fs.mkdirSync(cd);
  const r = await cross(["--cd", cd, "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: shim, FAKE_CODEX_DIR: fc.dir,
  });
  assert.equal(r.code, 0, r.stderr + r.stdout);
  const args = fc.args();
  assert.equal(args[args.indexOf("-C") + 1], cd);
  assert.match(r.stdout, /- Codex: ok/);
});

// ---------- Round-3 audit regressions (council.mjs) ----------

test("LC-02: a run killed during the chairman keeps stages 1 and 2 in the transcript", async () => {
  const dir = tmpDir();
  let chairmanAsked = false;
  const srv = await startServer((model, body) => {
    if (isChairman(body)) { chairmanAsked = true; return { hang: true }; }
    return null;
  });
  const r = await run(["q"], { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO },
    "", { onSpawn: async child => { await waitFor(() => chairmanAsked); child.kill("SIGTERM"); } });
  await srv.close();
  assert.notEqual(r.code, 0);
  const text = sessionText(dir);
  assert.match(text, /ANSWER FROM openai\/gpt-5\.6-terra/);
  assert.match(text, /ANSWER FROM x-ai\/grok-4\.5/);
  assert.match(text, /## Cross-reviews \(stage 2\)/);
  assert.match(text, /"ranking"/);
});

test("LC-02: SKILL.md runs the council in the background, not under a 300 s foreground timeout", () => {
  const skill = fs.readFileSync(path.join(ROOT, "skills", "llm-council", "SKILL.md"), "utf8");
  assert.match(skill, /run_in_background/);
  assert.doesNotMatch(skill, /300000/);
  for (const m of skill.matchAll(/(\d{6,}) ?ms/g)) assert.ok(Number(m[1]) >= 600000, m[0]);
});

test("LC-06: a review answered by the fallback is attributed to the fallback model", async () => {
  const dir = tmpDir();
  const srv = await startServer((model, body) =>
    isReview(body) && model === "anthropic/claude-fable-5"
      ? { status: 404, body: { error: { message: "No endpoints found" } } } : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k" });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  const text = sessionText(dir);
  assert.match(text, /### Reviewer: anthropic\/claude-opus-4\.8/);
  assert.doesNotMatch(text, /### Reviewer: anthropic\/claude-fable-5/);
});

test("LC-07: a commented-out key in .env is ignored", async () => {
  const srv = await startServer();
  const dir = tmpDir();
  const name = "OPENROUTER_API_KEY";
  fs.writeFileSync(path.join(dir, ".env"), `# ${name}=old-key\n${name}=new-key\n`);
  const r = await run(["q"], { LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(srv.requests[0].headers.authorization, "Bearer new-key");
});

test("LC-08: an HTTP 400 that is not 'model not found' does not trigger the fallback", async () => {
  const srv = await startServer((model, body) =>
    model === "anthropic/claude-fable-5" && !isReview(body) && !isChairman(body)
      ? { status: 400, body: { error: { message: "This endpoint's maximum context length is 200000 tokens." } } } : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: fastRetryDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k" });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /using fallback/);
  assert.equal(srv.requests.filter(q => q.body.model === "anthropic/claude-opus-4.8").length, 0);
});

test("LC-08: a 400 'not a valid model ID' still uses the fallback", async () => {
  const srv = await startServer(model =>
    model === "anthropic/claude-fable-5" ? { status: 400, body: { error: { message: "anthropic/claude-fable-5 is not a valid model ID" } } } : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: fastRetryDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k" });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /using fallback anthropic\/claude-opus-4\.8/);
});

test("LC-08: 429 and 5xx are retried and the member stays in the round", async () => {
  const seen = {};
  const srv = await startServer((model, body) => {
    if (isReview(body) || isChairman(body)) return null;
    seen[model] = (seen[model] || 0) + 1;
    if (model === "x-ai/grok-4.5" && seen[model] === 1) return { status: 429, body: { error: { message: "Rate limited" } } };
    if (model === "openai/gpt-5.6-terra" && seen[model] === 1) return { status: 503, body: { error: { message: "Overloaded" } } };
    return null;
  });
  const r = await run(["q"], { LLM_COUNCIL_DIR: fastRetryDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /FAILED/);
  assert.equal(seen["x-ai/grok-4.5"], 2);
  assert.equal(seen["openai/gpt-5.6-terra"], 2);
  assert.equal(r.stdout.split("\n").filter(l => /^\| \d/.test(l)).length, 2);
});

test("LC-08: a 402 (no credits) is not retried", async () => {
  const srv = await startServer(model =>
    model === "x-ai/grok-4.5" ? { status: 402, body: { error: { message: "Insufficient credits" } } } : null);
  const r = await run(["q"], { LLM_COUNCIL_DIR: fastRetryDir(), LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k", ...TWO });
  await srv.close();
  assert.equal(r.code, 3);
  assert.equal(srv.requests.filter(q => q.body.model === "x-ai/grok-4.5").length, 1);
});

test("LC-10: an http API URL that is not on this machine is refused before the key is sent", async () => {
  const r = await run(["q"], { LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_API_URL: "http://example.com/api/v1/chat/completions",
    OPENROUTER_API_KEY: "k", ...TWO });
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stderr, /LLM_COUNCIL_API_URL must use https/);
});

test("LC-10: an https API URL on another host gets a warning", async () => {
  const r = await run(["--dry-run", "q"], { LLM_COUNCIL_DIR: tmpDir(),
    LLM_COUNCIL_API_URL: "https://example.invalid/api/v1/chat/completions", ...TWO });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /warning: LLM_COUNCIL_API_URL sends your OpenRouter key to example\.invalid/);
});

// ---------- Round-3 audit regressions (cross-review.mjs) ----------

test("LC-03: a codex found through a relative PATH folder is the one that runs under --cd", async () => {
  const parent = tmpDir();
  const other = tmpDir();
  const marker = tmpDir();
  for (const [root, who] of [[parent, "RIGHT"], [other, "WRONG"]]) {
    fs.mkdirSync(path.join(root, "bin"));
    fs.writeFileSync(path.join(root, "bin", "codex.mjs"),
      `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(path.join(marker, "who.txt"))}, ${JSON.stringify(who)});` +
      `const a = process.argv.slice(2); fs.writeFileSync(a[a.indexOf("-o") + 1], "findings from ${who}");` +
      `process.stdin.resume(); process.stdin.on("end", () => {});`);
  }
  const r = await cross(["--cd", other, "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: "codex.mjs", PATH: "bin" + path.delimiter + process.env.PATH,
  }, "", { cwd: parent });
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.equal(fs.readFileSync(path.join(marker, "who.txt"), "utf8"), "RIGHT");
});

test("LC-04: a timeout kills a grandchild even when Codex itself already exited", { skip: IS_WIN }, async () => {
  const fc = fakeCodex();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
    FAKE_CODEX_MODE: "orphan", CROSS_REVIEW_TIMEOUT_MS: "1500",
  });
  assert.equal(r.code, 5);
  assert.match(r.stdout, /- Codex: timed out/);
  const pid = Number(fs.readFileSync(path.join(fc.dir, "grandchild.pid"), "utf8"));
  assert.ok(await waitFor(() => !alive(pid), 5000), "the grandchild was killed");
});

test("LC-05: the council without a final answer is not counted as ok", async () => {
  const dir = fastRetryDir();
  const srv = await startServer((model, body) =>
    isChairman(body) ? { status: 500, body: { error: { message: "boom" } } } : null);
  const fc = fakeCodex();
  const r = await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: dir, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k",
    LLM_COUNCIL_MODELS: "openai/gpt-5.6-terra,x-ai/grok-4.5", LLM_COUNCIL_CHAIRMAN: "c/chair",
    CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr); // Codex answered
  assert.match(r.stdout, /- Council: no final answer \(chairman failed\)/);
  assert.match(r.stdout, /Chairman unavailable/);
  assert.match(r.stdout, /- Codex: ok/);
});

test("LC-09: --dry-run exits 5 when the council fails, even though Codex is only simulated", async () => {
  const fc = fakeCodex();
  const r = await cross(["--dry-run", "--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), LLM_COUNCIL_MODELS: "a/one", CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir,
  });
  assert.equal(r.code, 5, r.stdout);
  assert.match(r.stdout, /- Codex: dry-run/);
  assert.match(r.stdout, /- Council: failed \(exit 1\)/);
});

test("LC-11: SIGKILL on cross-review still stops Codex and its grandchildren", { skip: IS_WIN }, async () => {
  const fc = fakeCodex();
  await cross(["--plan-file", planFile()], {
    LLM_COUNCIL_DIR: tmpDir(), CROSS_REVIEW_CODEX: fc.file, FAKE_CODEX_DIR: fc.dir, FAKE_CODEX_MODE: "hang",
  }, "", { onSpawn: async child => {
    await waitFor(() => fs.existsSync(path.join(fc.dir, "grandchild.pid")));
    child.kill("SIGKILL");
  } });
  const pid = Number(fs.readFileSync(path.join(fc.dir, "grandchild.pid"), "utf8"));
  assert.ok(await waitFor(() => !alive(pid), 5000), "Codex's grandchild was stopped");
});

// ---------- Agensi package: the standalone script built from council.mjs ----------

const BUILD = path.join(ROOT, "scripts", "build-agensi.mjs");
// Builds the standalone script into an empty folder, alone, as the marketplace runs it.
function buildStandalone() {
  const dir = tmpDir();
  const out = path.join(dir, "council.mjs");
  execFileSync(process.execPath, [BUILD, out], { stdio: "pipe" });
  return { dir, out };
}
// Runs the standalone script piped into node (no file path at all), with an empty HOME.
function runPiped(script, args, env, input) {
  return new Promise(resolve => {
    const home = env.HOME || tmpDir();
    const clean = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, ...env };
    const child = execFile(process.execPath, ["--input-type=module", "-", ...args], { env: clean, timeout: 30000 },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? err.signal) : 0, stdout, stderr }));
    child.stdin.end(fs.readFileSync(script));
  });
}
const listAll = d => fs.readdirSync(d, { recursive: true }).sort();

test("Agensi: the standalone script has the config embedded and no code-host link", () => {
  const { out } = buildStandalone();
  const code = fs.readFileSync(out, "utf8");
  assert.match(code, /const STANDALONE = true;/);
  assert.match(code, /const EMBEDDED_CONFIG = \{"council":/);
  assert.doesNotMatch(code, /github\.com/i);
  assert.ok(Buffer.byteLength(code) < 25000);
});

test("Agensi: no key -> exit 2 with a short message, nothing written", async () => {
  const { dir, out } = buildStandalone();
  const home = tmpDir();
  const r = await runPiped(out, ["hello"], { HOME: home });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /no OpenRouter API key found\. Nothing was sent/);
  assert.doesNotMatch(r.stderr, /\.env|\.config/);
  assert.deepEqual(listAll(home), []);
  assert.deepEqual(listAll(dir), ["council.mjs"]);
});

test("Agensi: a full run writes no file and ignores config files on disk", async () => {
  const { dir, out } = buildStandalone();
  const home = tmpDir();
  // Neither file may be read by the standalone script.
  fs.mkdirSync(path.join(home, ".config", "llm-council"), { recursive: true });
  fs.writeFileSync(path.join(home, ".config", "llm-council", "config.json"), JSON.stringify({ council: [] }));
  fs.writeFileSync(path.join(home, ".config", "llm-council", ".env"), "OPENROUTER_API_KEY=file-key\n");
  fs.writeFileSync(path.join(dir, "config.json"), "not json");
  const before = [...listAll(home)];
  const srv = await startServer();
  // Piped into node, stdin carries the script, so the question comes from a file.
  const qf = path.join(tmpDir(), "q.txt");
  fs.writeFileSync(qf, "Which is best?");
  const r = await runPiped(out, ["--question-file", qf], {
    HOME: home, LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "env-key",
  });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(srv.requests.length, 9);
  assert.equal(srv.requests[0].headers.authorization, "Bearer env-key");
  assert.equal(srv.requests[0].body.messages[1].content, "Which is best?");
  assert.match(r.stdout, /FINAL SYNTHESIS/);
  assert.match(r.stdout, /No transcript saved \(use --save-dir/);
  assert.deepEqual(listAll(home), before);
  assert.deepEqual(listAll(dir), ["config.json", "council.mjs"]);
});

test("Agensi: --models, --chairman and --save-dir work in the standalone script", async () => {
  const { out } = buildStandalone();
  const save = path.join(tmpDir(), "kept");
  const srv = await startServer();
  const r = await runPiped(out, ["--models", "openai/gpt-5.6-terra,x-ai/grok-4.5", "--chairman", "c/chair",
    "--save-dir", save, "q"], { LLM_COUNCIL_API_URL: srv.url, OPENROUTER_API_KEY: "k" });
  await srv.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(srv.requests.length, 5);
  assert.equal(srv.requests.at(-1).body.model, "c/chair");
  assert.equal(fs.readdirSync(save).length, 1);
  assert.match(r.stdout, /Full transcript: /);
});

test("plugin: --models and --chairman override the config, and an option without a value is refused", async () => {
  const r = await run(["--models", "a/one,b/two", "--chairman", "c/three", "--show-config"], { LLM_COUNCIL_DIR: tmpDir() });
  assert.equal(r.code, 0, r.stderr);
  const cfg = JSON.parse(r.stdout);
  assert.deepEqual(cfg.council, [{ model: "a/one" }, { model: "b/two" }]);
  assert.deepEqual(cfg.chairman, { model: "c/three" });
  const bad = await run(["--chairman", "--dry-run", "q"], { LLM_COUNCIL_DIR: tmpDir() });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--chairman needs a value/);
});
