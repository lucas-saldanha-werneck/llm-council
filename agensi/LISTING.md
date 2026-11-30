# Agensi listing: LLM Council

Text for the submit form at agensi.io/dashboard/submit. Not part of the ZIP.

## Skill Name

LLM Council

## Summary (max 300 characters)

Ask GPT, Claude, Gemini and Grok the same question. Each answers on its own, they rank each other's answers anonymously, and a chairman model writes one final answer, with the ranking and the cost. Runs on your own OpenRouter key.

## Description

LLM Council gets you a second, third and fourth opinion from models made by different companies, then merges them into one answer you can act on.

**How it works**

1. **Answers:** every council model (by default GPT-5.6 Terra, Claude Fable 5, Gemini 3.1 Pro and Grok 4.5) answers your question on its own, in parallel.
2. **Anonymous review:** every model reads all answers with the authors hidden and ranks them on accuracy and insight.
3. **Final answer:** a chairman model reads the answers and the reviews, keeps the strongest points, fixes the errors the reviews found, and writes one final answer. When members disagree in a way that matters, it says so in a short Disagreements section.

You get the final answer, a ranking table (mean position of each model across the valid reviews) and the cost of the run.

**What you can change**

- Pick the council and the chairman with any OpenRouter model ids, for example cheaper models for quick questions.
- Keep the full transcript (every answer and every review) in a folder you name.
- Dry run: the whole pipeline with fake answers, no credits spent.

**Where it stops**

- It needs your own OpenRouter API key with credits, in the `OPENROUTER_API_KEY` environment variable. The skill never asks for the key in the chat.
- Each run makes 9 model calls with the default council of four and takes 1 to 3 minutes. The cost depends on the models you pick and is printed at the end.
- If fewer than 2 members answer (often no credits left), it stops and says why. If the chairman fails, you still get the ranking.
- It writes no file unless you ask for a transcript.

Based on Andrej Karpathy's llm-council idea, rebuilt as one script that calls OpenRouter directly, with no web app.

## See it in action

**The request**

> Ask the llm council: should a 3-person startup use Postgres or SQLite for its first product, a B2B web app with about 200 users?

**The result**

The agent writes the question to a temporary file, runs the council and shows:

```
LLM Council: 4 members | chairman: anthropic/claude-fable-5
[1/3] Collecting individual answers...   ok x4
[2/3] Anonymous cross-review...          ok x4
[3/3] Chairman synthesizing...           ok

## Council final answer
Start with Postgres. At 200 users SQLite would cope with the load, but a B2B web app
usually runs on more than one app server soon, needs concurrent writes, row-level
permissions and managed backups, and every major host offers managed Postgres...
(full synthesis, with a short "Disagreements" section where members differed)

## Ranking (anonymous cross-review)
| # | Model                         | Answer | Mean position |
|---|-------------------------------|--------|---------------|
| 1 | google/gemini-3.1-pro-preview | C      | 1.50          |
| 2 | openai/gpt-5.6-terra          | A      | 2.00          |
| 3 | anthropic/claude-fable-5      | D      | 2.75          |
| 4 | x-ai/grok-4.5                 | B      | 3.75          |

Valid rankings: 4 of 4 reviews.

Cost: US$ 0.0xxx | Tokens: ... | No transcript saved (use --save-dir <folder> to keep one)
```

(Illustrative layout; the answer text, ranking and cost come from the real run.)

## Compatibility Note

Requires Node.js 18+ and your own OpenRouter API key with credits in the `OPENROUTER_API_KEY` environment variable. Works with any agent that can run a Node.js script and reach openrouter.ai.

## Permissions

- [ ] Nothing to install
- [x] Terminal / Shell: runs one Node.js script (`node`).
- [x] Read Files: only the temporary question file the agent writes.
- [ ] Write Files: none by default; with `--save-dir`, one markdown transcript in the folder the user names.
- [ ] Browser
- [x] Network Access: `https://openrouter.ai` (chat completions API) only.
- [x] Environment Variables: `OPENROUTER_API_KEY` (the user's own key, required). Optional: `LLM_COUNCIL_MODELS`, `LLM_COUNCIL_CHAIRMAN`, `LLM_COUNCIL_SAVE_DIR`, `LLM_COUNCIL_API_URL`.

Requires (one per line):

```
Node.js 18+
OpenRouter API key with credits (OPENROUTER_API_KEY)
```

## Pricing

Free.

## Categories (up to 3; the first is the main page)

1. Agents & Orchestration
2. Research & Analysis
3. LLM Ops

## Tags and use cases

llm council, multi-model, second opinion, openrouter, gpt, claude, gemini, grok, model comparison, decision review, peer review, ensemble

- Get a second opinion from several AI vendors before an important decision.
- Compare how GPT, Claude, Gemini and Grok answer the same question.
- Stress-test a plan, a design or an argument with anonymous cross-review.

## Limitations and FAQ

- **Does it use Agensi tools?** No. It calls OpenRouter with your own key.
- **Is the key sent anywhere else?** Only to openrouter.ai. A different API URL must be https and prints a warning.
- **Can I see each model's own answer?** Yes, run it with `--save-dir <folder>` and read the transcript.
