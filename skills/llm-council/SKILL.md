---
name: llm-council
description: Ask a council of LLMs from different vendors (by default GPT-5.6 Terra, Claude Fable 5, Gemini 3.1 Pro and Grok 4.5) through OpenRouter. Each model answers in parallel, then reviews and ranks the other answers anonymously, and a chairman model writes the final answer. Use when the user asks for the "llm council", "ask the council of LLMs", "ask the other models", "what do other LLMs think", "a second opinion from several models or vendors", "compare GPT, Gemini, Grok and Claude", or wants an important decision checked by models from different companies. It spends the user's OpenRouter credits.
version: "0.4.0"
metadata:
  author: Lucas Saldanha Werneck <lucas@2olhares.com>
  tags: [council, llm, openrouter]
---

# LLM Council

Asks the same question to several LLMs from different vendors through OpenRouter, lets them rank each other's answers anonymously, and returns the chairman's final answer with the ranking, cost and transcript path. `scripts/council.mjs` does all of it; don't rebuild the flow by hand.

## How to run

1. Write the user's question, in full and unchanged, to a new temporary text file with the Write tool. Don't summarize it.
2. Run the script with that file, with the Bash tool's `run_in_background: true`, and wait for the completion notification (don't poll, don't sleep):

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/llm-council/scripts/council.mjs" --question-file "/path/to/question.txt"
```

- Never put the question text inside the shell command (`$(...)`, backticks and quotes would be run or changed); only the file path goes there. `--question-file -` reads stdin.
- Progress goes to stderr, the result to stdout as markdown. A run takes 1 to 3 minutes but can pass the foreground limit of 10 minutes; the transcript is saved after every stage, so a stopped run keeps the answers already paid for.
- Each run spends the user's OpenRouter credits. If the question looks trivial, ask the user before running.
- `--dry-run` fakes the answers and runs the whole pipeline with no cost. `--show-config` prints the config in effect.

## What to do with the result

1. Show the **Council final answer** in full. If it ends with a warning that it was cut off at the output token limit, tell the user.
2. Show the **ranking table** and the line under it with how many reviews gave a valid ranking (a review counts only if it ranks every answer exactly once). If none did, the script says the ranking is unavailable; say so too, don't invent an order.
3. Give the cost and the transcript path (every answer and review is saved in `~/.config/llm-council/sessions/`, or `$LLM_COUNCIL_DIR/sessions/`).
4. If the user wants one model's own answer, read the saved transcript. Don't run the council again.

## Errors

- **Exit 2 (no API key):** tell the user to set `OPENROUTER_API_KEY` in the environment Claude Code runs in, or in `~/.config/llm-council/.env` (`chmod 600`). Keys come from https://openrouter.ai/keys and need prepaid credits. Never ask the user to paste the key into the chat.
- **Exit 3 (fewer than 2 members answered):** usually no credits or an OpenRouter outage (balance: https://openrouter.ai/credits). Answers and each member's error are in the partial transcript named on stderr.
- **Exit 5 (chairman failed):** no final answer, but the ranking and transcript are delivered. Say there is no synthesis, show the ranking, point to the transcript.
- **Exit 1:** bad config, missing question or unreadable question file; the message says which.
- **Exit 4 (cannot save transcripts):** nothing was sent to OpenRouter, no credits spent. Tell the user the folder from the message, or suggest a writable `LLM_COUNCIL_DIR`.
- **"Transcript not saved" in the result:** answer and cost are valid; tell the user the individual answers can't be read later.
- **Model gone (404, or 400 "not a valid model"):** the script tries the `fallback` model if set; otherwise change the model in the user config. 429 and 5xx are retried before a member is dropped.

## Config

Defaults are in `${CLAUDE_PLUGIN_ROOT}/skills/llm-council/config.json`; don't edit it (updates replace it). To change models write `~/.config/llm-council/config.json` with only the keys to override, for example `{ "council": [ { "model": "openai/gpt-5.6-terra" }, { "model": "deepseek/deepseek-v4-pro" } ] }`, or set `LLM_COUNCIL_MODELS` (comma-separated ids) and `LLM_COUNCIL_CHAIRMAN`. Valid ids: https://openrouter.ai/models. Needs Node.js 18+.
