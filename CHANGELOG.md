# Changelog

All notable changes to this plugin. Versions follow `.claude-plugin/plugin.json`.

## 0.4.0 (2026-12-06)

Shorter skills, same behaviour. llm-council SKILL.md went from 7,167 to about 4,500 characters and cross-review from 5,459 to about 3,500: the Purpose, Instructions, Prerequisites, Limitations, Troubleshooting and Examples sections repeated the body and are gone. All stops, exit-code handling, the read-only Codex rule and the merge table are unchanged. No script changed.

## 0.3.8 (2026-11-30)

- Council: new `--models`, `--chairman` and `--save-dir` options (same as `LLM_COUNCIL_MODELS`, `LLM_COUNCIL_CHAIRMAN`, and a transcript folder). A missing default config now gives a clear error.
- New Agensi package: `scripts/build-agensi.sh` builds `dist/agensi/llm-council.zip` with a standalone council script generated from `council.mjs` (config embedded, no file read or written unless asked). cross-review is not in it: it needs the Codex CLI and a second script.

## 0.3.7 (2026-11-15)

- Tests: every temp folder is removed when the suite ends, and the fake Codex and its grandchild are killed; a new test runs the suite in its own temp folder and checks that nothing is left. The plugin code is unchanged (a timeout, SIGTERM and SIGKILL already stop Codex's whole process group).

## 0.3.6 (2026-11-13)

- Both skills: version and tags, plus Purpose, Prerequisites, Limitations and Troubleshooting sections.
- README: demo video and skill score badges; adds SECURITY.md.

## 0.3.5 (2026-11-13)

- Add author metadata, Instructions and Examples to SKILL.md.

## 0.3.4 (2026-11-12)

- Council: saves the transcript after every stage and on abort, retries 429/5xx with backoff, requires https for `LLM_COUNCIL_API_URL`.
- cross-review: kills the process group on timeout and stops reviewers if it is killed; a chairman failure or a simulated Codex no longer counts as an answer.
- The skill runs the council in the background.

## 0.3.3 (2026-11-11)

- Points to the catalog repo's new name, `lucas-tools`.

## 0.3.2 (2026-11-11)

- Catalog renamed to `lucas-tools`.

## 0.3.1 (2026-11-09)

- Docs: one-line description, catalog install, heading names.

## 0.3.0 (2026-11-08)

- New skill cross-review: send the same plan to the LLM council and to Codex and merge the answers.
- Timeouts kill the process tree; `--cd`, command quoting, cleanup and status fixes.
- CI runs the tests on Linux, macOS and Windows.

## 0.2.0 (2026-11-08)

- Safe question passing, strict ballots, safer transcripts.

## 0.1.0 (2026-11-08)

- First release: a multi-vendor LLM council as a Claude Code plugin.
