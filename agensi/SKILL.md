---
name: llm-council
description: Ask a council of LLMs from different vendors (by default GPT-5.6 Terra, Claude Fable 5, Gemini 3.1 Pro and Grok 4.5) through the user's own OpenRouter key. Each model answers in parallel, then reviews and ranks the other answers anonymously, and a chairman model writes the final answer. Use when the user asks for the "llm council", "ask the other models", "what do other LLMs think", "a second opinion from several models or vendors", "compare GPT, Gemini, Grok and Claude", or wants an important decision checked by models from different companies. It spends the user's OpenRouter credits.
summary: Ask GPT, Claude, Gemini and Grok the same question; they rank each other's answers anonymously and a chairman model writes one final answer, with the ranking and the cost. Uses your own OpenRouter key.
version: "0.3.8"
tags: [council, llm, openrouter, multi-model, second-opinion]
---

# LLM Council

## Purpose

Ask the same question to several LLMs from different vendors, let them rank each other's answers anonymously, and return a chairman's final answer with the ranking and the cost.

Runs the three stages of Andrej Karpathy's llm-council idea by calling the OpenRouter API directly:
1. Every council model answers the question on its own, in parallel.
2. Every model reviews and ranks the anonymized answers.
3. The chairman model writes one final answer from all answers and reviews.

The script `scripts/council.mjs` does all of it. Don't rebuild the flow by hand.

Requires: Node.js 18 or newer; an OpenRouter API key with credits in the `OPENROUTER_API_KEY` environment variable.

## Instructions

1. Check that `node --version` is 18 or newer and that `OPENROUTER_API_KEY` is set (`node -e "process.exit(process.env.OPENROUTER_API_KEY ? 0 : 1)"`; never print the key). If either is missing, tell the user before going on (see Errors).
2. Write the user's question, in full and unchanged, to a new temporary text file. Don't summarize it.
3. Run `scripts/council.mjs` exactly as shipped, the way this package's scripts are run (written unchanged to a temporary file, run, then removed), with the question file:

```bash
node "<temp copy of scripts/council.mjs>" --question-file "<temp question file>"
```

4. Show the result (see What to do with the result), then delete the temporary question file.

Rules for running it:

- Never put the question text inside the shell command. Questions often contain `$(...)`, backticks or quotes, and the shell would run or change them. Only file paths go in the command. `--question-file -` reads the question from stdin instead (only when the script itself is not piped into node).
- Progress goes to stderr. The final result goes to stdout as markdown.
- A run usually takes 1 to 3 minutes; three rounds of calls of up to 240 s each, plus retries, can take longer. Give the command a timeout of at least 10 minutes, or run it in the background and wait for it to finish.
- Each run spends the user's OpenRouter credits. If the question looks trivial, ask the user before running.
- The script writes no file unless the user asks for a transcript (see Options).

## Options

Add these to the command when the user asks for them:

- `--models <id,id,...>`: the council members (at least 2 OpenRouter model ids, comma-separated). Replaces the default four.
- `--chairman <id>`: the model that writes the final answer.
- `--save-dir <folder>`: save the full transcript (every answer and every review) as a markdown file in that folder. Only when the user asks to keep it, in a folder the user names.
- `--dry-run`: fake answers, no credits spent, nothing sent. Use it to check the setup.
- `--show-config`: print the models and limits in effect, then stop.

The environment variables `LLM_COUNCIL_MODELS`, `LLM_COUNCIL_CHAIRMAN` and `LLM_COUNCIL_SAVE_DIR` do the same as the first three options. Valid model ids are listed at https://openrouter.ai/models.

## What to do with the result

1. Show the user the **Council final answer** (the chairman's synthesis) in full.
2. Show the **ranking table** (how the models rated each other's anonymous answers) and the line under it that says how many reviews gave a valid ranking. A review counts only if it ranks every answer exactly once. If none did, the script says the ranking is unavailable; say so too, don't invent an order.
3. If the final answer ends with a warning that it was cut off at the output token limit, tell the user.
4. Give the cost of the run (last line).
5. Individual answers are only kept when `--save-dir` was used. Without it, offer to run again with `--save-dir` if the user wants each model's own answer; don't make them up.

## Errors

- **Exit code 2 (no API key):** tell the user to set `OPENROUTER_API_KEY` in the environment their agent runs in, then start the agent again. Keys are created at https://openrouter.ai/keys and need prepaid credits. Never ask the user to paste the key into the chat, and never print it.
- **Exit code 3 (fewer than 2 members answered):** usually no credits left or an OpenRouter outage. The balance is at https://openrouter.ai/credits. Each member's error is on stderr.
- **Exit code 5 (chairman failed):** there is no final answer, but the ranking is delivered. Say there is no synthesis and show the ranking.
- **Exit code 1:** bad options, missing question or unreadable question file. The message says which.
- **Exit code 4 (cannot save the transcript):** the `--save-dir` folder can't be created or written. Nothing was sent and no credits were spent.
- **Model gone (404, or 400 "not a valid model"):** the script tries the fallback model when the default config has one. Otherwise pick another id with `--models` or `--chairman`. Rate limits (429) and server errors (5xx) are retried a few times before a member is dropped.

## Limitations

- Each run spends the user's OpenRouter credits (9 model calls per question; the cost depends on the models and the length of the answers, and is printed at the end) and takes 1 to 3 minutes.
- Needs network access to openrouter.ai and the user's own OpenRouter key.
- A review counts toward the ranking only if it ranks every answer exactly once.

## Examples

- User: "ask the llm council whether we should use Postgres or SQLite for this app". The agent writes the question to a temporary file, runs the council, then shows the final answer, the ranking table and the cost.
- User: "what do other LLMs think about this plan?". Same flow; the plan goes in the question file.
- User: "ask the council with cheap models". The agent adds `--models` and `--chairman` with cheaper OpenRouter ids the user picks or agrees to.
- User: "ask the council, but dry run first". The agent adds `--dry-run`: the pipeline runs with fake answers and no credits are spent.
