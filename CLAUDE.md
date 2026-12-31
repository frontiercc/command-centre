# CLAUDE.md

Guidance for Claude, or any AI assistant, helping someone contribute to Frontier Command Centre. Read it before changing code. [CONTRIBUTING.md](CONTRIBUTING.md) is the human version.

## What Command Centre is

A single Next.js 15 (App Router) application, backed by PostgreSQL through Drizzle, styled with Tailwind, and run in Docker. Command Centre receives OpenTelemetry from Claude Code, Claude Cowork and Claude in Office/Google. Office and Google work (Excel, Word, PowerPoint, Outlook and Google Sheets, Docs and Slides) is stored beside Cowork with `cowork_messages.product` set (`lib/otel/office-receiver.ts`). It pulls Claude Chat, Claude Cowork and Claude Code sessions from Anthropic's Compliance API, and usage, cost, seat and spend limit figures from its Analytics API; the Admin API is on the roadmap. It also pulls ChatGPT and Codex activity from OpenAI's Compliance API (`lib/openai/`), with a stand-in for testing in `scripts/openai-mock/`. Command Centre measures whether the work people hand to AI (Claude, ChatGPT and Codex) is becoming deeper and more valuable, and governs what it stores.

Command Centre is a downstream observer. Activity arrives after a prompt has reached Claude, ChatGPT or Codex, so the product can flag, alert on and restrict access to what it stores, but can never block, alter or delay a prompt.

## Where things are

- `app/` holds pages, and `app/api/` the API routes.
- `components/` holds React components. The design kit is `components/precision/ui.tsx`.
- `lib/` holds business logic. Telemetry receivers are in `lib/otel/`, and the database schema is `lib/db/schema.pg.ts`.
- `lib/db/migrations-pg/` holds migrations, each registered in `meta/_journal.json`.
- `test/` holds Vitest tests, which all run on PostgreSQL. Use `createTestDatabase()` from `test/helpers/db.ts`.
- `docs/` holds the product, security and AI data flow documentation, with running it on AWS or Azure in `docs/running-in-azure-or-aws.md` and the cloud build files in `deploy/`.
- `@/` maps to the repository root, for example `@/lib/db/client`.

## Commands

```bash
npm ci
npm run dev        # dev server on port 3000; needs DATABASE_URL
npm run lint
npx tsc --noEmit
npm run build
CCC_TEST_PG_URL=postgresql://ccc:ccc-local-dev@127.0.0.1:5432/postgres npx vitest run test/<file>.test.ts
```

Name test files explicitly. Without `CCC_TEST_PG_URL`, every test file starts its own PostgreSQL container.

## Setting Command Centre up for someone

When someone asks you to install or set up Command Centre, follow the Quick start in [README.md](README.md) exactly, in order, and nothing else.

- Use the README's commands for their system: PowerShell on Windows, Terminal on macOS and Linux.
- Create `.env` only with the setup command. Never edit or overwrite an existing `.env`.
- Run `docker compose up -d --build` as a background task. Tell them it has started and takes about four minutes the first time, check on it about every 30 seconds and say what it is doing, and tell them as soon as it finishes, without waiting to be asked.
- Then wait until http://localhost:3001 answers, find the one-time setup token in the Hub's log, as the README shows, and give it to them.
- Load sample data only after they say their admin account exists, and only if they want it.
- Run the sample data load as a background task, so the person is never left waiting on a silent command. Tell them it has started and takes about six minutes, check on it about every 30 seconds and say what it is doing, and report the result as soon as it finishes, without waiting to be asked.
- When you finish, tell them the folder you installed into, and that Admin → Ingestion in Command Centre shows the collector address and bearer token, with the Claude settings ready to copy.
- If a step fails, stop and report the error exactly. Do not work around it, change ports or edit files to make it pass.

## Rules you must follow

These protect the product's credibility. A change that breaks one will be rejected.

1. **Keep measured and judged apart.** Figures from telemetry are measured. Figures from a model or an assumption are judged or estimated: they carry a grey "AI-judged" or "Estimate" tag and say so in words, and their bars use the lighter petrol shade. Colour alone never tells them apart. Never add them together.
2. **Not measured is null, never zero.** Return `null` and show "not measured". An unpriced model has no cost, not $0.
3. **A model never writes a number that is stored or shown**, except judgements labelled as such: the dashboard's risk score and estimates of time by hand. Compute figures in code and pass them in. Model-written text is checked against them.
4. **No person-level data in the metrics connector** (`lib/connector/`, `/api/export/`, `/api/mcp`). Organisation-wide figures only.
5. **Never store more than the first 50 words of an AI reply.** That covers Claude Code, Claude Cowork, ChatGPT and Codex. For Claude Chat, store no reply text at all.
6. **Every API route makes an explicit role decision.** A session is not authorisation. Prompt text goes through `gateContentRead` in `lib/auth/content-access.ts`. `test/api-route-authz-coverage.test.ts` enforces this.
7. **New API routes** export `dynamic = 'force-dynamic'`, return JSON, and report errors with `errorResponse` from `lib/api/errors.ts`. Never return an exception's message to the caller.
8. **Configuration keys** the interface saves go in `allowedKeys` in `app/api/config/route.ts`. Secrets are registered in `lib/config-secrets.ts`.
9. **Anthropic clients** are created with `createAnthropicClient()` from `lib/anthropic/client.ts`.
10. **Interface text** is British English, plain and short, with no em dashes.

## Before you finish

- Run the type check, lint, the build, and the tests for every file you touched.
- Keep the change small and focused on one thing.
- Tell the person to note in the pull request that an assistant helped.
- Before any release, patches included, run the review in [.github/RELEASE-REVIEW.md](.github/RELEASE-REVIEW.md): several independent reviewer agents, then a separate judge. Never call a release ready before the judge answers "release".
- Do not invent behaviour, figures or file paths. Read the code first, and say so when you are unsure.
