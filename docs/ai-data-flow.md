# Frontier Command Centre: AI Data Flow and Sub-processors

Command Centre uses Anthropic's Claude models for some of its features, such as grading how deeply people delegate work, writing briefings and drafting skills. This document explains exactly what those features send to Claude, where the data goes, what comes back, how replies are checked and how you switch each feature off.

It also covers the data Command Centre reads from the Compliance APIs: Claude Chat, Claude Cowork and Claude Code from Anthropic's, and ChatGPT and Codex from OpenAI's. It covers the other services Command Centre can call, and how people stay in control of AI output. It also sets out how Command Centre sits against the EU AI Act and ISO/IEC 42001.

It lists the sub-processors involved. Everything here applies however you run Command Centre, on your own server or on AWS or Azure.

**Contents:** [Summary](#summary) · [Measured and AI-judged](#measured-and-ai-judged) · [The Claude API key and applicable terms](#the-claude-api-key-and-applicable-terms) · [Data residency and network path](#data-residency-and-network-path) · [Inventory of AI features](#inventory-of-ai-features) · [Feature detail](#feature-detail) · [The Anthropic Compliance API pull](#the-anthropic-compliance-api-pull) · [The OpenAI Compliance API pull](#the-openai-compliance-api-pull) · [The Analytics and Admin API pulls](#the-analytics-and-admin-api-pulls) · [Prompt injection and output control](#prompt-injection-and-output-control) · [Human oversight](#human-oversight) · [Positioning against the EU AI Act and ISO/IEC 42001](#positioning-against-the-eu-ai-act-and-isoiec-42001) · [Running with AI features off](#running-with-ai-features-off) · [Sub-processors and external services](#sub-processors-and-external-services)

## Summary

Command Centre calculates its measured figures in code from the activity data, with no AI involved. Only a defined set of features uses Anthropic's Claude models. They grade the depth and kind of work in prompts, write briefings and summaries, and assess flagged messages. They also match sessions to use cases, find recurring processes and draft skills. When an admin turns it on, Ask the data answers admins' questions.

Each of these calls goes from the Hub, on infrastructure you control, directly to `api.anthropic.com`, using a Claude API key your organisation supplies, or to Amazon Bedrock in your own AWS account if you choose it. No service run by the Command Centre project sits in the data path. Claude is the only model used, and Command Centre does no training or fine-tuning and keeps no embeddings or vector store.

Command Centre only sees prompts after they have reached Claude, ChatGPT or Codex, so it cannot block them.

## Measured and AI-judged

**Measured** figures are counted from the activity of every connected product: Claude Code, Claude Cowork, Claude in Office/Google, Claude Chat, ChatGPT and Codex. **AI-judged** figures are a Claude model's assessment of that work. Anything not measured is shown as "not measured", never as zero. For example:

| Measured from telemetry | Judged by AI |
|---|---|
| Prompts, sessions, active time, tokens, models used | How deeply work was delegated (one of three tiers), and the kind of work |
| Spend, from Claude Code's token counts and Claude Cowork's reported cost (Claude in Office/Google spend is an estimate from its token counts, shown separately), and from ChatGPT's and Codex's token counts at OpenAI's published rates (a ChatGPT cost record with only token totals is valued at OpenAI's own figure) | How long the work would take by hand (an estimate) |
| Lines of code, commits, pull requests, edits accepted | Which use case a session belongs to, and suggested new use cases |
| Sessions that produced a file, chargeback and FinOps totals | Briefings, recommendations, the risk score and the written parts of reports |
| Personal data and intent detection (pattern and phrase matching) | Whether a possible personal-data match is genuine, and how serious a risky intent is |

Some figures are worked out in code from AI judgements, such as the Work Pulse question cards (people doing meaningful or frontier work, the share of such tasks, and how many people do half of the frontier work) and the weekly tier charts, so they carry the judgement's limits.

### How AI output is checked

- **Numbers in briefings:** every number the AI writes must appear in the figures it was given. A sentence that fails is removed, and a briefing that cannot be repaired is not shown. The risk score is the one number the AI sets itself.
- **Numbers in Ask the data:** the same check applies to every answer, against the figures its lookups returned. Arithmetic (changes, shares, sums) is done in code by a calculate lookup, never by the model.
- **Fixed answers:** grading, use case matching and suggestions must reply in a fixed format. Code rejects or sets aside anything outside it, such as a use case that does not exist. A tier that does not exist is recorded as Tier 1, and an unknown kind of coding work as "other".
- **People decide:** suggested use cases, capabilities and skill drafts only count once a person accepts them.
- **Monthly tier audit:** each month, an admin can grade 50 Work Pulse prompts without seeing the AI's grade, and Command Centre reports how often they agree (Admin → Work Pulse → Audit).
- **Human-time spot checks:** each month, an admin can check 20 of the AI's by-hand estimates per product.

A benchmark kit, so you can run Command Centre's grading against your own labelled examples and a model of your choice, is on the roadmap.

## The Claude API key and applicable terms

Command Centre uses up to four Anthropic credentials, all supplied by your organisation. Only the Claude API key is used for model calls; the other three are used only for read-only pulls and are optional.

| Credential | Used for | Where it is set | Access it needs |
|---|---|---|---|
| Claude API key | Every model call in this document | Admin → Access & Keys (stored encrypted in the database), or optionally the `ANTHROPIC_AI_API_KEY` environment variable, which can come from your secret store | Standard Messages API access |
| Compliance Access Key | Read-only pull of Claude Chat history, Claude Cowork and Claude Code sessions and, optionally, the organisation activity feed | Admin → Access & Keys (stored encrypted), or the `COMPLIANCE_ACCESS_KEY` environment variable | `read:compliance_activities` and `read:compliance_user_data` only |
| Analytics API key | Read-only pulls from the Claude Enterprise Analytics API: per-person daily usage counts, the organisation's assigned seat count and cost, and, with `read:spend_limits`, members' spend limits and pending requests for more usage | Admin → Access & Keys (stored encrypted), or the `ANTHROPIC_ANALYTICS_API_KEY` environment variable | `read:analytics` |
| Admin API key (on the roadmap) | Read-only pull of a Claude Console organisation's cost, used only when no Analytics API key is set | Admin → Access & Keys (stored encrypted), or the `ANTHROPIC_ADMIN_API_KEY` environment variable | Cost report: a Claude Console Admin API key. Spend limits: a Claude Enterprise key with `read:spend_limits` |

A key saved in the admin pages takes precedence over the environment variable. Saved keys are encrypted at rest, masked when read back and removable only through an audit-logged Remove action. The Command Centre project does not supply, hold or proxy any of these keys. Because the key is yours, the calls are made under your organisation's agreement with Anthropic, and the commercial, data retention and data processing terms that apply are those of that agreement.

Anthropic's Commercial Terms of Service state that Anthropic may not train models on customer content from its services, and they incorporate Anthropic's Data Processing Addendum by reference. Zero data retention is a separate arrangement that Anthropic enables for an organisation on request; under it, Anthropic does not store prompts or responses at rest once the API response is returned. Your organisation should confirm with Anthropic which terms and arrangements apply to its own account.

Anthropic lists the API capabilities that Command Centre uses beyond plain messages (structured outputs, PDF input and prompt caching) as eligible for zero data retention. Ask the data also uses tool use, so check Anthropic's list for that if you rely on zero data retention. Structured outputs are eligible with one qualification: prompts and outputs are not stored, but the JSON schema itself is cached for up to 24 hours after its last use. Command Centre's schemas are fixed in code and contain no prompt text or personal data. Anthropic also designates certain models as requiring 30-day retention, which places them outside zero data retention, so if you rely on it, check each model you select in the admin pages against Anthropic's list.

We recommend a dedicated Anthropic workspace and key for Command Centre, so that its usage is attributable and can be limited separately.

## Data residency and network path

The Hub runs where you run it: with Docker Compose, on a machine you choose; on a cloud, in the region you choose. Model calls are HTTPS requests from the Hub to `api.anthropic.com`, through whatever outbound route your network gives it.

Command Centre's AI features call the Anthropic API with your organisation's key, so where Anthropic processes those calls follows your organisation's agreement with Anthropic and the settings of the Anthropic workspace that holds the key.

With **Connect to Claude through** set to **Amazon Bedrock**, the same calls, with the same content, go instead to Amazon Bedrock in your AWS account, in the region you set, through an Amazon cross-region inference profile: EU, US or Asia Pacific for regions there, and Amazon's global profile, which can process requests in AWS regions worldwide, for any other region. Your agreement with AWS governs them, and no Anthropic API key is used.

Model calls are the main path by which prompt-derived text leaves your infrastructure; Slack and Microsoft Teams, described under Sub-processors, are the other. The optional archive taken before retention deletes data writes expiring records, including stored prompts, to an Amazon S3 bucket you name.

The application makes no call to Anthropic beyond those listed in this document and none to the Command Centre project. The destinations the Hub calls, depending on which features you use, are these.

| Destination | Purpose | Data leaving your infrastructure |
|---|---|---|
| `api.anthropic.com` | Model calls, model list, key tests, and the Compliance, Analytics and Admin API pulls | As described in this document |
| `bedrock-runtime.<region>.amazonaws.com` | Model calls and the key test, only with Amazon Bedrock chosen | As described in this document, plus the Bedrock API key |
| Your Slack incoming-webhook URLs | Weekly Digest, high-priority alerts, Weekly Highlights | Described under Sub-processors |
| Your Microsoft Teams Workflows webhook URLs | Weekly Digest, high-priority alerts | Described under Sub-processors |
| Your SMTP relay | Weekly Digest email, password reset email | Described under Sub-processors |
| `api.chatgpt.com`, and the short-lived download links it returns | Reading ChatGPT and Codex activity from OpenAI's Compliance API | To `api.chatgpt.com`: the OpenAI Admin API key, your workspace and organisation IDs, and how far the sync has read. The download links receive no key |
| `api.github.com` | Developer Pulse GitHub overlay | Access token and repository names |
| Your Amazon S3 archive bucket | Optional archive before retention deletes data | Expiring records, including stored prompts |
| Your identity provider | Single sign-on (OpenID Connect) | Standard OIDC exchange |
| `graph.microsoft.com`, or your national cloud's Microsoft Graph address | Department sync from Microsoft Entra ID | At sign-in, the person's own Microsoft access token; for the daily lookup, an app-only token. Email addresses and departments come in; nothing about your people is sent |
| Your Microsoft Entra sign-in address, for example `login.microsoftonline.com` | The app-only token for department sync's daily lookup | The single sign-on app's client ID and secret |
| Your cloud provider's services, if you run on a cloud | For example on AWS: ECR, CloudWatch Logs, Secrets Manager and KMS | Images, logs and secrets, within your own cloud account |

![AI data flow and trust boundaries](diagrams/AI%20data%20flow%20and%20trust%20boundaries.png)

*Figure 1. Where prompt-derived data travels. No service run by the Command Centre project is in any path.*

## Inventory of AI features

Claude in Office/Google (Excel, Word, PowerPoint, Outlook and Google Sheets, Docs and Slides) prompts are stored beside Claude Cowork prompts with the app recorded, so every feature below that reads Claude Cowork prompts reads Claude in Office/Google prompts too, under the same switches. No feature sends Office document content: Command Centre never stores it.

The table lists every model call in the application. Defaults are the values a fresh installation uses. Most model settings are chosen in the admin pages from the list of models your key can reach. "Masked" and "cleaned" describe the text preparation set out after the table. "Always on" marks a call that is part of a core function rather than a feature with its own switch. Every call stops when the API key is removed, or the Bedrock API key if you use Amazon Bedrock. A key can also be set as the `ANTHROPIC_AI_API_KEY` environment variable: Remove does not clear that copy, so clear it too, then run `docker compose up -d`.

| Feature | Trigger | Model setting (default) | Data sent | Switch off |
|---|---|---|---|---|
| Work classifier | Every 5 minutes, and straight on while there is a backlog; 25 prompts per call | Work Pulse classifier model (Haiku) | Claude Cowork, ChatGPT Work and ChatGPT Chat prompts, masked, up to 4,000 characters; Claude Chat prompts, masked, in full; tool, skill and connector names; pseudonymous ids | Work Pulse off; Classify ChatGPT prompts off (ChatGPT prompts only) |
| Code session classifier | Every 30 minutes, and straight on while there is a backlog; 20 sessions per call | Developer Pulse classifier model (Haiku) | Claude Code and Codex session metadata; first prompt masked, up to 200 characters | Classifier or Developer Pulse off; prompts off sends metadata only; Classify Codex sessions off (Codex sessions only) |
| Session descriptions | Hourly, up to 400 sessions | Core AI model (Haiku) | Up to 8 prompts per session, masked, 600 characters each | Session descriptions off |
| Did the AI's answers work first time? | Hourly, and straight on while there is a backlog; up to 8 finished sessions per call | Core AI model (Haiku) | Claude Code, Claude Cowork, ChatGPT and Codex sessions: each prompt, cleaned and masked, up to 1,000 characters, and the first 50 words of the reply to it, masked | Admin → Work Pulse, "Did the AI's answers work first time?" off; Work Pulse or Developer Pulse off (that page's sessions); Classify ChatGPT prompts or Classify Codex sessions off (that platform only) |
| Human time estimates | Hourly (Claude Cowork and ChatGPT); with the classifier (Claude Code and Codex) | Core AI model; Developer Pulse classifier model | Up to 8 masked prompts, output file names (Claude Cowork only), connector names, department name | Human time off, per surface |
| Briefings | Weekly, monthly, or on request | Briefing models (Sonnet; personal follows Core AI) | Computed figures, kinds of work, department names; the personal briefing also the person's display name | Work Pulse or Developer Pulse off (scheduled runs) |
| Dashboard briefing | On opening the Dashboard, cached up to 10 minutes | Core AI model (Haiku) | Organisation figures, recent alert titles, use case titles, acceptable use policy | Always on |
| Ask the data (preview) | When an admin asks a question | Claude Haiku 5.5, fixed | The question and up to four earlier questions from the same conversation; the page it was asked from and what that page shows; the figures the pages hold for the lookups the model chooses, including people's names, email addresses, departments and per-person figures, Anthropic spend limits, names of files produced, use case phrases, alert titles and the person they relate to; no whole prompt, alert explanations or evidence | Off until an admin turns it on (Admin → Ask the data); admins only; monthly spend cap |
| Intent severity assessment | When a prompt matches an intent phrase | Core AI model (Haiku) | The matched prompt as written, matched phrases, acceptable use policy | Always on |
| Personal-data confirmation | When one of seven shape-only patterns matches | Core AI model (Haiku) | The matched prompt, or the matched first 50 words of a reply, as written, pattern name, masked value | Always on |
| Governance reports | On request | Core AI model (Haiku) | Chosen report sections, usage snapshots, 20 most recent alerts with their evidence, which can include up to 200 characters of a prompt or reply opening | Do not generate |
| Anomaly and adoption analysis | Daily (anomalies); adoption nudges only through the API | Core AI model (Haiku) | Event metadata, flag reasons, per-person activity counts including Codex turns and tokens and ChatGPT replies, acceptable use policy; no prompt text | Switch off all its alert types under Admin → Risk Scoring (daily run); do not call the API |
| Use case session judging | Hourly, and straight on while there is a backlog; 10 sessions per call | Session judging model (Sonnet) | Up to 6 cleaned prompts per session, 400 characters each; use case definitions | Use Cases content off |
| Process mining | Every 7 days | Department process model (Sonnet) | Samples of up to 120 cleaned prompts, 600 characters each | Use Cases content off |
| Transcript extraction | On request | Extraction model (Haiku) | The transcript or document an administrator or manager uploads | Do not use |
| Ideation | On request | Ideation model (Sonnet) | Organisation aggregates and the user's own messages | Do not use |
| Workflow impact summary | On request | Organisation briefing model (Sonnet) | A use case's title, measured counts and tool names | Do not use |
| Skill drafting | On request | Drafting model (Sonnet) | Up to 60 cleaned excerpts, 600 characters each, labelled by letter | Use Cases content off |
| Weekly Highlights | On request, admin only | Highlights model (Sonnet) | Up to 18 masked Tier 3 work prompts from Claude and ChatGPT, up to 4,000 characters each | Highlights off |
| Model list and key test | Admin pages | None | The key only | Not applicable |

**Where each prompt is written.** Every prompt is built in the source code, so you can read what is sent. The two classifiers also include the tier definitions an admin sets on the tiers tabs, and the Work classifier includes the connector and skill evidence rules set there.

| Feature | Source |
|---|---|
| Work classifier | `lib/pulse/tier-config.ts`, `lib/pulse/classifier.ts` |
| Code session classifier | `lib/pulse/code/classifier-prompt.ts` |
| Session descriptions | `lib/pulse/session-descriptions.ts` |
| Did the AI's answers work first time? | `lib/pulse/reply-outcomes-prompt.ts`, `lib/pulse/reply-outcomes.ts` |
| Human time estimates | `lib/pulse/session-estimates.ts`, `lib/pulse/human-time.ts` |
| Briefings | `lib/pulse/briefings/`, `lib/pulse/code/briefing.ts` |
| Dashboard briefing | `app/api/ai/briefing/route.ts` |
| Ask the data | `lib/ask/run.ts`, with its lookups in `lib/ask/lookups.ts` |
| Intent severity | `lib/intent/assess.ts` |
| Personal-data confirmation | `lib/pii/confirm.ts` |
| Governance reports and anomaly analysis | `lib/anthropic/ai/` |
| Use case session judging | `lib/usecases/session-judge.ts` |
| Process mining | `lib/usecases/process-mining.ts` |
| Transcript extraction | `lib/usecases/extract.ts` |
| Ideation | `lib/usecases/ideate.ts` |
| Workflow impact summary | `lib/usecases/impact-summary.ts` |
| Skill drafting | `lib/usecases/skill-draft.ts` |
| Weekly Highlights | `lib/highlights/compose.ts` |

Features with no model call include FinOps chargeback and its insight card, Spend Review, the Weekly Digest, the Metrics Connector, the Skills and Connectors Board, the use case governance rollup and all alert delivery.

### How text is prepared before it is sent

Two preparation steps recur in the paragraphs that follow.

**Masking** replaces structured personal data and secrets with masked forms, using the same twenty patterns Command Centre uses to flag messages:

- personal data: email addresses; UK, US and Brazilian phone numbers; National Insurance numbers; US Social Security numbers; payment card numbers (Luhn-checked); IBANs; IP addresses; dates of birth with a label; passport numbers with a label; Brazilian CPF (checksum-validated) and RG;
- secrets: API keys, cloud access keys, GitHub tokens, JWTs, private keys, connection strings and labelled passwords, each in its common forms.

**Cleaning** goes further for the Use Cases features. It keeps only the person's own words, removing system-inserted wrappers such as uploaded-file lists and scheduled-task preambles, replaces web links with `[link]` and file paths with `[path]`, and then applies masking. Weekly Highlights applies the same link and path replacement and masking to its work items.

### Pseudonymous identifiers

Where a call needs to distinguish people or sessions, it uses internal identifiers, never a name or an email address. The Work classifier and the anomaly analysis send person and session identifiers; the Code session classifier sends a session identifier only. The skill drafter labels people A, B, C. Where a feature sends a person's display name, its description below says so; where a person has no display name, their email address is sent in its place.

## Feature detail

### Work classifier

Each everyday-work prompt, from Claude Chat, Claude Cowork, Claude in Office/Google, ChatGPT Chat and ChatGPT Work, is classified once for its tier of delegation and its kind of work, so its text is sent to Anthropic whichever product it came from. Switching off **Classify ChatGPT prompts** under **Admin → Work Pulse** stops new ChatGPT prompts being sent; those already classified keep their labels. A batch carries:

- each prompt's stored text after masking (prompts from telemetry and OpenAI's Compliance API are capped at 4,000 characters at ingest; Claude Chat prompts are stored and sent in full);
- the session's connector, skill and tool names and counts;
- for each person, their previously observed tiers and kinds of work, keyed by pseudonymous identifier.

Stored tiers are limited to 1, 2 and 3, and the kind of work must come from the configured taxonomy: any other kind of work is recorded as a failed classification and retried, never coerced into a plausible value. Confidence is clamped to the range 0 to 1. From a successful reply, only the labels, the capability flags and the confidence are stored. Switching off Work Pulse stops the classifier.

### Code session classifier

Each Claude Code and Codex session is classified for kind of work and tier once it has been idle for 30 minutes. Runs started by a script are recognised by a rule, labelled "Automated runs" and not sent once recognised. Of the rest, a session still running after two hours receives a provisional classification, replaced when it ends. Switching off **Classify Codex sessions** under **Admin → Developer Pulse** stops Codex sessions being sent. The call carries a metadata digest: a pseudonymous session identifier, repository and branch where captured, duration, prompt and model-call counts, tool actions and failures, commits, and skill, connector and model names. Unless the prompt option is switched off, it also carries the session's first prompt, masked and truncated to 200 characters. Assistant text is never sent. A work type outside the configured taxonomy is recorded as "other".

When Human time is on for Code, the same call also receives lines added and removed, pull requests and up to five later prompts (masked, at most 250 characters each as stored). It then returns a by-hand time estimate for Tier 2 and 3 sessions. A separate estimate-only call fills that estimate for sessions already classified, without classifying them again.

### Session descriptions

For Claude Cowork sessions and Claude Chat and ChatGPT conversations that the frontier views can show (Tier 3 work or a capability in the last 30 days), a background job writes one sentence describing what the work was. The call carries up to eight of the session's prompts, each masked and truncated to 600 characters, with the classifier's kind of work and the connector names. A reply is accepted only if it is a single sentence of at most 220 characters with no line breaks and every number in it appears in the prompts; one repair attempt is allowed, and a session is abandoned after three refused attempts. The accepted sentence is masked again, labelled "AI summary", shown only to administrators, managers and the person concerned, and deleted when its session's retention window passes: the Claude Chat window for a Chat conversation, the Cowork window for the rest. Switching descriptions off stops new ones and hides existing ones.

### Did the AI's answers work first time?

For Claude Code, Claude Cowork, ChatGPT and Codex sessions that carry the opening of the replies (from Claude Code's or Claude Cowork's telemetry, Anthropic's Compliance API or OpenAI's), a background job reads each finished session with two or more prompts from the last 30 days, once it has been quiet for two hours, and again when it has new prompts. The call carries each prompt the person typed, cleaned and masked and cut to 1,000 characters, and the first 50 words of the reply to it, masked, with the name of the assistant it ran on. A long session sends its first 10 and last 40 turns. From what the person asked next, it says whether each answer worked first time, needed correcting, came back as a question or was given up on. When an answer didn't work, it also gives a reason from a fixed list and a note of at most 12 words. The reply must match a fixed shape; outcomes for turns not asked about are dropped, and the note has digits, paths, links and personal data removed before it is stored. Only these labels and the note are stored, on the prompt's row, labelled AI-judged. Retention's strip mode clears the note with the prompt. Claude in Office and Google prompts are never sent: they carry no reply. ChatGPT sessions are not sent while **Classify ChatGPT prompts** is off, nor Codex sessions while **Classify Codex sessions** is off. Switching it off stops new judgements and hides the panels.

### Human time estimates

For each Tier 2 or 3 Claude Cowork session or ChatGPT conversation in the last 30 days that has measured active time, a separate call estimates how long the same result would take by hand. A ChatGPT conversation's time is measured from the times of its prompts and replies; no file names are sent for it. It carries up to eight masked prompts of 600 characters, up to ten names of files the session produced (file names only, masked, never content), the session's connector names, the person's department name and the kind of work. The reply must be three whole numbers of minutes in order; anything else is refused, with one repair attempt and three attempts in all. Only the three numbers are stored, always presented as estimates beside the measured time of the session or conversation.

### Briefings

Four briefings are written by a model:

- a personal weekly briefing for each person with Work Pulse prompts (Claude Cowork, Claude Chat or ChatGPT) classified in the past week, on Sunday evening or when that person, an administrator or a manager asks;
- a monthly executive briefing, on the first of the month;
- department briefings, when an administrator or manager asks;
- a weekly Developer Pulse briefing, which receives spend, sessions, commits and actions per prompt for each tool in use, Claude Code and Codex.

They receive figures computed in code: tier counts, kinds of work, measured deep-work facts, department names, and spend and shipping figures. When ChatGPT prompts were classified in the period, they also receive classified prompts and people for each product, with each vendor's share of work at Tier 2 or 3. When Claude in Office/Google was used, the executive and department briefings receive sessions and people per app. Every percentage and week-on-week change is worked out before the call. Department and executive briefings never receive names; the personal briefing receives the person's display name and their own figures. No prompt text, AI summary or file name is included.

Every briefing is number-checked: each number in the reply must appear in the data sent (rounded forms allowed). A refused reply gets one retry naming the offending numbers. If the retry is also refused, sentences carrying unchecked numbers are removed, provided at least half the text survives. Failing that, the exchange is repeated once more from the start. If it still fails, nothing is stored and the previous briefing stays on screen. Briefings are stored in the Hub database. Scheduled briefings run only while Work Pulse (or, for the Developer Pulse briefing, Developer Pulse) is on; administrators and managers can also request a briefing.

### Dashboard briefing

Opening the Dashboard produces a short narrative, a risk score and up to six recommendations, cached in memory for up to ten minutes (a refresh makes a new call). The call carries:

- organisation-level figures: active users, alert counts by severity, session and commit counts, and spend;
- the titles, types and statuses of the ten most recent alerts;
- the titles of up to five adopted and five at-risk use cases;
- per-department counts of open process opportunities;
- your acceptable use policy, if one is configured.

The dashboard briefing is number-checked like the briefings, except for the model's own risk score. It gets only the one retry, not the repeat from the start. If that also fails, the Dashboard shows the last narrative it produced while one is still held in memory. The dashboard briefing is not written to the database. Reads are recorded in the access audit log.

### Ask the data

Ask the data (in preview) lets an admin ask a question in their own words, on its own page, from the slide-out panel in the top bar, or from the jump-to search. It is off until an admin turns it on in Admin → Ask the data, it is available to admins only, and it always runs on Claude Haiku 5.5.

The model never reads the database. It chooses from a fixed set of lookups. Each lookup calls the API route behind a page (the Dashboard, Work Pulse, a department, Developer Pulse, FinOps, Spend Review, Alerts, the S&C Board, Use Cases) with the asking admin's own session. So it receives exactly the figures that page shows, under the same access rules.

What a lookup returns is reduced before it is sent. Any field that could carry a prompt, an AI reply, an alert's explanation or evidence, is removed, and any other text over 160 characters is dropped. The call therefore carries organisation figures and, where the question needs them, people's names, email addresses, departments and per-person figures, such as a person's spend by kind of work, their Anthropic spend limit or who has the most open alerts. It can also carry the names of files people's work produced, and a use case's phrases, some of which are words found in prompts. It carries no whole prompt.

Sent with it are the question, up to four earlier questions from the same conversation (never their answers), the page it was asked from, and a short note of what that page shows: its period, team and product filter.

Every number in an answer is checked against what the lookups returned (see How AI output is checked). An answer that fails gets one correction; after that, the sentences carrying unchecked numbers are removed, and if most of the answer would go, the admin is told it could not give a checked answer. Questions it is not built for (prompt text, reasons the data does not show, forecasts beyond the pages' projections, judging a person's worth, writing emails or reports, changing anything) are declined.

Each question is logged with who asked, when, from which page, the lookups that ran, the outcome and the cost at list price. The answer text is never stored. Each time a question is logged, rows older than the admin's retention setting (90 days by default) are deleted, and questions stop for the rest of the month once the admin's monthly spend cap is reached.

### Intent severity assessment

When a Claude Cowork, Claude Code, Claude Chat, ChatGPT or Codex prompt matches one of the intent categories (for example bulk export of records or bypassing authentication), one call assesses how serious it is in context. The assessment judges the request itself, so it must see the prompt as written. It receives the full prompt as received from telemetry, the Compliance API or OpenAI's Compliance API, fenced as untrusted user text. It also receives the matched categories and phrases and your acceptable use policy. The reply's severity must be one of four levels; any other value becomes "medium". The severity is added to the message's flag reason, and the model's short reasoning and recommended action are stored on the alert. Without a key, the alert takes the category's default severity; if the call fails, the alert is raised at medium severity for manual review. Detection itself never depends on the model. Each built-in and custom intent category can be switched off individually on the Intent Detection page.

### Personal-data confirmation

Seven personal-data patterns identify a value by its shape alone: UK National Insurance numbers, UK, US and Brazilian phone numbers, IBANs, IP addresses and US Social Security numbers. Before an alert is raised for one of these on a Claude Cowork, Claude Code, ChatGPT or Codex prompt, or on the first 50 words of a reply, one call asks whether the match is genuinely that identifier in context. The call must see the context to judge, so it carries the matched text as written, the pattern name and the masked value, with the reply constrained to a JSON schema of a verdict and a one-sentence reason. The call runs after the message is stored, never inside the ingest request, and only where the 24-hour per-person deduplication would otherwise raise an alert.

Every failure path counts as "confirmed", so the check can reduce false alarms but cannot silence a real one by breaking. A dismissal suppresses the alert but leaves the message flagged, with "(dismissed)" recorded against the pattern in the Audit Log and the reason, masked, stored alongside. Retention's strip mode clears the reason with the content it describes.

### Governance reports

A report is generated on request by an administrator, manager or viewer, who chooses its sections. Compliance and analytics sections are built in code and passed to the model with an instruction to include them unchanged. The model writes the executive summary, usage, adoption, alerts and recommendations from the data supplied. The call carries:

- the chosen sections;
- up to 50 stored daily usage snapshots;
- how many alerts raised in the report's period are still on record, by status, and the twenty most recent of them (for the selected department, where one is chosen), each with its title, explanation, the person's display name (or email address where no name is set) and the evidence recorded with it.

For a personal-data alert, that evidence includes up to 200 characters of the matched prompt or reply opening as received, unmasked. For an intent alert, it includes the model's assessment, which can quote the prompt. Both are removed from the alert when retention removes the prompt.

The Spend Review section is available to administrators and managers only. It names the ten largest spenders, with their department, spend, main kind of work and suggested better routes, and the people who work most efficiently against colleagues on the same kind of work. For the current month, where a key can read spend limits, it also names the people at or near their Anthropic spend limit, with their spend against it, and those with a pending request for more usage. Where no name is set, it gives the email address.

The finished report is stored in the Hub and its generation is recorded in the access audit log.

### Anomaly and adoption analysis

Once a day, while Claude is connected, by API key or through Amazon Bedrock, and at least one of its alert types is on under **Admin → Risk Scoring**, a model is asked to identify unusual usage patterns. A second call, which suggests adoption nudges, has no button in the app. It runs only if an administrator, manager or viewer calls `/api/ai/analyze` directly. It sends 30 days of daily usage figures. The daily call sends:

- event metadata, such as pseudonymous user and session identifiers, event types, tool names, timings and flag reasons (which name the pattern or intent category and carry no content);
- per-person daily activity counts;
- per-person counts of Codex turns and tokens and of ChatGPT replies over the last day and week, keyed by pseudonymous identifier;
- your acceptable use policy, where one is set.

No prompt text is sent. Alerts it proposes are filtered to the alert types you have enabled before they are stored; the adoption suggestions are returned to the caller and not stored.

### Use case session judging

Each finished Claude Cowork, Claude Chat, ChatGPT, Claude Code or Codex session (idle 30 minutes, within the last 13 weeks) in a department with live use cases is judged once. The judgement decides which, if any, of that department's use cases the session is an instance of. It is judged again when the session gains new activity or those use cases change. Claude Chat conversations that ended more than a day ago, such as history just imported or read again because a use case changed, are read after everything else, newest first and at most 2,000 a day (about 200 calls), so a large hub's history is sent over several days. One whose reply could not be read counts towards that day's 2,000.

A call covers up to ten sessions and carries:

- the department name;
- each use case's title, description and phrases, under short labels (U1, U2);
- for each session: its surface, its prompt count, and up to six cleaned prompts of 400 characters (the first two, middle two and last two);
- each session's skill and connector names;
- where captured, up to three names of files uploaded, three names of files made and six connector actions for each session.

Assistant text, identities and session identifiers are not sent.

The reply is constrained to a JSON schema, with extended thinking off. Models that cannot turn it off, such as the newest Opus, run at low effort. Only labels from the supplied list are accepted, so the model cannot attribute a session to anything else. A short reason is stored after cleaning, up to 200 characters, and follows each surface's retention window. Matches feed the use case's weekly counts automatically. When the Use Cases content switch is off, no call is made and only sessions running a use case's own codified skill count.

### Process mining

Every seven days, Command Centre reads each department's recent prompts to suggest specific, recurring processes. Each read sends up to 120 cleaned prompts of 600 characters, sampled across the window with a limit per person, and up to six reads per department per surface (Work: Claude Cowork, Claude Chat and ChatGPT; Code: Claude Code and Codex) depending on volume. A cross-department pass makes four further reads of up to 120 prompts, each labelled with its department name, never a person. Each session's first excerpt may carry the same file-name and connector-action clues as session judging. Previously proposed titles are included so that dismissed work is not proposed again.

Replies are schema-constrained with thinking off (on models that cannot turn it off, such as the newest Opus, at low effort). A proposal is discarded if:

- its title, story or value statement contains any digit;
- it cites an excerpt that does not exist;
- the cited work does not span at least two days and two people (and, for the cross-department pass, two departments);
- its title is on the excluded list or describes an excluded kind of work.

Suggested keywords that do not appear in the cited text are dropped. Survivors are masked again before storage as open suggestions, which a person must add or dismiss. Every count shown on a suggestion is computed in code from the sessions the suggestion cites. When the content switch is off, no call is made and existing department suggestions are hidden and kept.

### Transcript extraction and ideation

An administrator or manager can upload a workshop transcript (text, Markdown or VTT, or a Word or PDF file of up to 15 MB) to extract candidate use cases. Text and Word files are sent as text inside tags marked as data; a PDF is sent to the model as a document. The reply's candidates are returned for review and nothing is stored until a person adds one.

The ideation assistant is a brainstorming conversation grounded only in organisation aggregates: the ten most-used skill names, ten under-used connector names, the ten most common kinds of work in Work Pulse and in Developer Pulse across every connected product, and department names. It also receives the administrator's or manager's own messages in that conversation. No prompt text from any person is sent. The conversation is not stored on the server, and suggested use cases are added only by a person.

### Workflow impact summary

On a use case's page, an administrator or manager can generate a short summary of its measured usage. The call carries a facts object only: the title, weeks measured, session count, measured and estimated hours, and the names of the top three skills, top three connectors and top model. Any number not in the facts rejects the whole summary. The accepted text is masked and cached on the use case.

### Skill drafting

From a confirmed use case, an administrator or manager can draft an Agent Skill. The call carries:

- the use case's title, description and departments;
- the story, rhythm and delegation depth from its mined suggestion, where there is one;
- the skill and connector names observed in its sessions;
- the digit sequences that appear in the excerpts;
- up to 60 cleaned excerpts of 600 characters (at most ten per person) from Work sessions already matched to the use case, in Claude Cowork, Claude Chat or ChatGPT. Each is dated to the day, labelled by person as A, B, C and marked if it is a follow-up.

Measured usage counts are not sent; the message states only how many excerpts it carries.

The reply is constrained to a JSON schema with thinking off (on models that cannot turn it off, such as the newest Opus, at low effort). Before anything is stored, code checks that:

- every required section is present;
- the steps and quality rules cite real excerpts;
- every number and unit appears in the excerpts;
- every system the draft names, of those the organisation is known to use, appears in the evidence;
- no passage of twelve or more words copies a prompt;
- the text contains no email address, link, file path or maskable personal data.

Up to two automatic repairs are attempted. Minor problems are passed to the owner as notes; serious ones discard the draft. The owner can review and edit the draft before downloading it. Drafting is unavailable when the content switch is off.

### Weekly Highlights

An administrator can generate a draft post describing what the past week's work produced. The call sends up to eighteen of the week's Tier 3 everyday-work prompts from Claude and ChatGPT, with links and file paths replaced and personal data masked, up to 4,000 characters each, together with each prompt's kind of work. Scheduled-task prompts are excluded, and no name field is sent. The reply may contain no digits, each sentence must cite a supplied item, and the text is masked on the way out. The draft is shown for editing, is never stored, and is sent to Slack only when the administrator chooses to send the edited text.

## The Anthropic Compliance API pull

For Claude for Enterprise organisations, Command Centre reads Claude Chat, Claude Cowork and Claude Code activity back from Anthropic's Compliance API with your Compliance Access Key. The pull involves no model call. Every request is an HTTPS GET to `api.anthropic.com` carrying only the key, pagination cursors, chat identifiers, page sizes, sort order and a date bound. No prompt text, personal data or other content is sent. The sync runs every two minutes by default. It asks Anthropic only for messages within your Chat retention window or the configured backfill window, whichever is shorter. The client makes no deletion call.

For Claude Chat, Command Centre stores what a person sent and a description of what Claude did, never what Claude said. User prompts are stored as text, beside Claude Cowork prompts, with the names of any attached files, and go through the same personal-data and intent detection as other surfaces. Assistant replies are reduced to metadata: the model, the number of artifacts and generated files with their titles and file names (personal data masked), and the names of any connectors it called. Their text is never written to the database. Claude Chat prompts are stored in full rather than truncated to the 4,000-character limit applied to telemetry. The organisation activity feed is a separate, optional sync, off by default, which stores audit-event metadata only.

With the same key, Command Centre also reads Claude Cowork sessions (in Anthropic's cloud and in Claude Desktop) and Claude Code sessions from the Compliance API's session endpoints, the same read-only way: a GET with the key, a date bound, page sizes and session identifiers. A session is read once it has been quiet for five minutes. Command Centre keeps from each transcript:

- the prompts a person typed, up to the same 4,000 characters as telemetry, each checked for personal data and intent;
- the first 50 words of Claude's final reply to each prompt, with its word count, whether it contains code and the model;
- for a session telemetry never sent, the names of the tools Claude used and whether each succeeded, never their inputs or results;
- for a Claude Cowork session, the names and addresses of files and other resources linked in it (telemetry's copy of a prompt keeps them too).

It discards the rest of the transcript once read: the rest of each reply, tool inputs and results, and the text Claude's apps add to a session themselves. Anthropic's export does not mark which messages a person typed, so Command Centre removes a helper agent's instructions (which Claude writes into its own tool call) and recognises the text Claude Code and Claude Cowork add by how it starts. Where telemetry saw the session, telemetry decides which prompts count: Command Centre fills the words into a prompt that telemetry sent redacted, adds the reply's opening, and keeps nothing else from the transcript. Each prompt is matched to telemetry's copy, so it is stored once. Claude Cowork does not say which telemetry session a transcript belongs to, so a prompt that cannot be matched with certainty is kept, and can occasionally be counted twice. Claude Code's own telemetry can also send reply text (`OTEL_LOG_ASSISTANT_RESPONSES`, see [Connect Claude](connect-claude.md)), and so can Claude Cowork's; the same 50 words are kept from either. Reply openings are checked for personal data and raise an alert like a prompt. They are sent to Claude in three ways: masked, for [Did the AI's answers work first time?](#did-the-ais-answers-work-first-time); as written, for the personal-data confirmation, when one matches a pattern that needs confirming; and as written, up to 200 characters, as alert evidence in a governance report

Within Command Centre, Claude Chat prompts are part of Work Pulse: the Work classifier sorts each one into a tier and a kind of work, and a conversation with Tier 3 work can receive a session description. Both calls are described above and send the prompt masked. The intent severity assessment also sends prompt text, and a governance report can carry that assessment's reasoning, which may quote the prompt. With Use Cases on, Claude Chat prompts are also sent, cleaned, for use case session judging, process mining and skill drafting, unless its content switch is off. Weekly Highlights, when it is on, sends Tier 3 Claude Chat prompts, masked.

## Agent actions

While an administrator has **Record what AI agents do** switched on (Admin → Ingestion; off by default), the Hub keeps a record of each action Claude Code, Claude Cowork and Codex take, for the Audit Log's Agent actions tab: the tool, the command, file or web address it acted on, the reason Claude gave for it, whether it ran and who or what decided, and the machine when Claude Code sends it. Code hides passwords, keys and personal data before anything is saved, where it can recognise them; an unusual one could be missed. **No part of it is sent to any model.** Command output, and what file tools and connectors read or write, are never stored; text typed into a command itself is part of the command.

## The OpenAI Compliance API pull

For ChatGPT Enterprise and Edu workspaces, Command Centre reads ChatGPT and Codex activity from OpenAI's Compliance API with your OpenAI Admin API key. The pull involves no model call. Every request is an HTTPS GET to `api.chatgpt.com` carrying the key, your ChatGPT workspace ID (or, for costs, your OpenAI organisation ID), the log type and how far the sync has read. No prompt text or other content is sent to OpenAI. OpenAI answers a download with a short-lived link, which the Hub fetches over HTTPS without the key. The client makes no deletion call.

The sync runs about every five minutes and reads four logs: ChatGPT conversation messages, Codex logs, Codex turns and, when an organisation ID is set, costs. Its first run reaches back 30 days, or less if the Cowork or Code retention window is shorter, and it never imports a record older than those windows.

What it stores:

- ChatGPT Chat and ChatGPT Work prompts, beside Claude Cowork prompts, and Codex prompts, beside Claude Code prompts: the first 4,000 characters and a 250-character preview, with the names of files attached in ChatGPT. They go through the same personal-data and intent detection as other prompts.
- For each ChatGPT reply, its model, its time, and how many files the export lists on it and their names (names only, never a folder, with personal data masked), and the first 50 words of its text with its word count and whether it contains code, kept on the prompt it answered. Never the rest of the text or the files' contents.
- For each Codex response (`PROMPT_RESPONSE_RECEIVED` in the Codex log), the first 50 words of its text, its word count and whether it contains code, kept on the prompt it answered. Reply openings are checked for personal data and raise an alert like a prompt.
- The names of the skills ChatGPT used and of the connectors called through Codex and ChatGPT Work.
- For each Codex turn, the model, token counts and OpenAI's own cost figures.
- For each Codex tool call, the tool name, whether it failed and whether it was a `git commit`. The command is read to spot a commit, and is stored only while [Agent actions](#agent-actions) is on.
- When Codex writes a spec, plan or task file, the feature's folder name and the step, never what the file says.
- OpenAI's hourly cost records: tokens and cost per person, model and product.
- Each person's OpenAI account identifier.

Everything else in the log files is discarded once the file is read. A prompt with no single plain email address is skipped, and nothing is written for people on the exclusion list.

### ChatGPT and Codex prompts in AI features

ChatGPT prompts are part of Work Pulse and Codex sessions part of Developer Pulse, so the features described above send their prompt text to Anthropic in the same way as Claude's. This table sets out what each feature sends from ChatGPT and Codex, and how to stop it.

| Feature | ChatGPT | Codex | How to stop it |
|---|---|---|---|
| Work classifier | Prompts, masked | No | Classify ChatGPT prompts off, or Work Pulse off |
| Code session classifier, and Code human time estimates | No | First prompt masked; later prompts when Code human time is on | Classify Codex sessions off |
| Session descriptions | Prompts of conversations with Tier 3 work or a capability, masked | No | Session descriptions off |
| Human time estimates (Work) | Prompts, masked | No | Human time off |
| Did the AI's answers work first time? | Prompts and the first 50 words of each reply, masked | Prompts and the first 50 words of each reply, masked | Classify ChatGPT prompts or Classify Codex sessions off |
| Use case session judging | Prompts, cleaned | Prompts, cleaned | Use Cases content off |
| Process mining | Prompts, cleaned | Prompts, cleaned | Use Cases content off |
| Skill drafting | Prompts, cleaned | No | Use Cases content off |
| Weekly Highlights | Tier 3 prompts, masked | No | Highlights off |
| Intent severity assessment | The matched prompt as written | The matched prompt as written | Remove the Claude API key, or the Bedrock API key |
| Personal-data confirmation | The matched prompt or reply opening as written | The matched prompt or reply opening as written | Remove the Claude API key, or the Bedrock API key |
| Governance reports | Alert evidence, up to 200 characters of a prompt or reply opening | Alert evidence, up to 200 characters of a prompt or reply opening | Do not generate |

Switching off **Classify ChatGPT prompts** also keeps new ChatGPT work out of session descriptions, human time estimates and Highlights, because those use the classifier's tiers. It does not stop use case judging, process mining, skill drafting, the intent assessment or the personal-data check. To stop new ChatGPT and Codex prompts reaching Anthropic altogether, remove the OpenAI Admin API key: no new activity then arrives. Prompts already stored can still be read by the features in the table until retention removes them, unless you switch those features off.

## The Analytics and Admin API pulls

The Admin API integration is on the [roadmap](../README.md#roadmap): the code is in place but has not been checked against a live organisation, so leave its key unset for now. This section describes what both do when switched on.

Two further read-only pulls are available, each making no call until its key is set. Neither involves a model call. Every request is an HTTPS GET to `api.anthropic.com` carrying only the key and query parameters (a date or month, page sizes, pagination cursors and a status filter); no prompt text or other content is sent.

**Analytics API.** With the Analytics API key, the Hub reads `GET /v1/organizations/analytics/users` for each day. On first use it reads the most recent week of available days, then each new day about three days after it ends. For each person, Anthropic returns their Anthropic user identifier and email address with the day's activity counts:

- Chat messages, conversations, projects, files uploaded, artifacts, and skills and connectors used;
- Claude Code sessions, commits, pull requests and lines changed;
- Cowork messages.

The Hub stores the counts as one daily usage snapshot per person. It matches each to an existing person record by email, or creates one where none exists. Snapshots are kept for 365 days by default, are included in a person's export and are removed by erasure. Governance reports and the anomaly and adoption analysis include them, as described above.

Once a day the Hub also reads `GET /v1/organizations/analytics/summaries` for the last week and keeps one number from its most recent day: the organisation's assigned seat count. The response carries organisation totals only, no person. FinOps compares that count with active people to estimate unused seats when no licensed seats figure has been entered.

**Cost and spend limits.** Two further reads use the Analytics API key, or the Admin API key when no Analytics API key is set.

- **Cost.** While FinOps is switched on, the Hub reads the organisation's cost from the start of the current month (`GET /v1/organizations/analytics/cost`) every few minutes, and a past month's when someone opens it. It is grouped by product, model, context window, speed, cost type and token type. The Hub compares Anthropic's cost for Claude Code and Claude Cowork, the products Command Centre measures itself, with Command Centre's own figures; Claude Chat and other products are left out of the comparison. A second read gives each person's cost by product, with their Anthropic user identifier, name and email address. FinOps shows it, leaving out anyone on the exclusion list, and keeps it in the database for about two hours. When the two totals differ by at least a threshold you set, an alert records the period and the percentage difference.
- **Spend limits.** These need a Claude Enterprise key with the `read:spend_limits` scope; a Claude Console Admin API key cannot read them. When Spend Review is opened, or a report with the Spend Review section is generated for the current month, the Hub reads each member's effective spend limit (`GET /v1/organizations/spend_limits/effective`) and pending requests for more usage (`GET /v1/organizations/spend_limit_increase_requests`). For each member these carry their Anthropic user identifier, name and email address, the limit, spend so far in the period and where the limit is set. The results are matched to people by email, held in memory for up to five minutes and not written to the database, except in a saved report. They appear in Spend Review and in a report's Spend Review section, as described above.

The Hub makes no call that sets or removes a limit, or approves or denies a request.

## Prompt injection and output control

Captured prompts are written by your people, and some will contain instructions. Command Centre's design is that no model output can act on anything.

- **No agency.** Models are called through the Messages API only. One feature gives a model tools: Ask the data, which has a fixed set of lookups. Each lookup reads the figures behind a page through that page's own API route, with the asking admin's session and access rules. Two read nothing: one does a calculation in code, and the other declines the question. No lookup writes anything. No model can query the database directly, reach a connector, send a message or change configuration or access control.
- **Fencing.** The calls that judge a person's text (both classifiers, the intent assessment and the personal-data confirmation) wrap it in a dedicated tag. They remove any copy of that tag from inside the text, so it cannot close the block early. They tell the model that requests inside the block about how to rate or format the answer are material to assess, never instructions. Transcript extraction, session descriptions and human time estimates carry a comparable instruction. Use case judging, process mining, skill drafting and Weekly Highlights do not yet use this tag; their replies are checked in code.
- **Constrained replies.** The personal-data confirmation, session judging, process mining and skill drafting use JSON-schema structured output. Every judged value is checked in code. Tiers, kinds of work, severities, verdicts and use case labels must come from fixed or configured lists, and confidence is clamped. Anything else is a failure or a safe default.
- **Numbers.** Briefings, the dashboard briefing, Ask the data answers, session descriptions and the workflow impact summary may only repeat numbers present in the data sent. Process mining and Highlights may contain no digits at all. Skill drafts may use only numbers found in the excerpts. Judgements a model expresses as figures, such as a tier, a confidence, a by-hand time estimate and the dashboard risk score, are labelled as AI-judged or estimated.
- **Detection is deterministic.** Pattern and phrase matching flags a message in the Audit Log, with the pattern or intent category recorded, before any model is involved. Within that detection, a model judgement sets only two things: the severity of an intent alert, and whether a match on one of the seven shape-only personal-data patterns raises an alert. The flag on the message stays either way.

## Human oversight

- **Labelling.** AI-judged figures, estimates and AI-written summaries carry a grey tag and say so in words, so colour alone never marks them. Estimates are shown beside measured time and cost, never combined with them.
- **Confirmation by a person.** Capability candidates identified by the classifier are confirmed or dismissed by a person before they count as confirmed capabilities. Use cases mined from prompts, extracted from transcripts or proposed in ideation exist only as suggestions until a person adds them. Skill drafts can be reviewed and edited by an owner before download. Highlights drafts are sent only when an administrator chooses to send them.
- **Quality checks.** A monthly sample of classifier decisions is drawn for administrators to review and score, and the Classifier health tabs show queue depth, failures, tier distribution and confidence. Administrators can also spot-check human time estimates.
- **No automated decisions about people.** Alerts and judgements are advisory. Nothing in Command Centre changes a person's access, blocks their use of Claude, ChatGPT or Codex or takes any action against them.

## Positioning against the EU AI Act and ISO/IEC 42001

The following is offered to support your own assessment and is not legal advice.

Under the EU AI Act, Command Centre uses general-purpose AI models supplied by Anthropic to classify and summarise employees' work with Claude, ChatGPT and Codex, and your organisation is the deployer. The relevant provision is Annex III, point 4. It treats as high-risk the AI systems intended to make decisions affecting work-related relationships, or to monitor and evaluate the performance and behaviour of people in them. Command Centre's design points away from that category. Its judgements describe pieces of work rather than rate people, its outputs are advisory and labelled, and it takes no decision about anyone. It does, however, give administrators and managers per-person views, including individual delegation profiles and Spend Review, which names people. Whether a deployment falls within Annex III therefore depends on use: if those views inform the evaluation of individual employees, treat the deployment as potentially high-risk and assess it accordingly.

Under GDPR, the processing involves employee personal data and, through prompts, potentially any personal data employees typed. A data protection impact assessment is appropriate, as is consultation with employee representatives where your jurisdiction requires it. Command Centre makes no solely automated decision with legal or similarly significant effect within the meaning of Article 22.

Command Centre's design aligns with several ISO/IEC 42001 control objectives:

- an inventory of AI uses and their data (this document);
- administrator control of the model used for most features;
- data minimisation through masking and cleaning;
- human oversight and confirmation steps;
- monitoring of classifier quality;
- an access audit log that records report generation, Highlights drafts, skill drafting, dashboard briefing reads and Ask the data questions.

These statements describe alignment only; certification applies to an organisation's management system.

## Running with AI features off

Every model call depends on the Claude API key, or the Bedrock API key when Claude is reached through Amazon Bedrock. Without that key, no model call is made. A key can also be set as the `ANTHROPIC_AI_API_KEY` environment variable: Remove does not clear that copy, so clear it too, then run `docker compose up -d`. For a clean configuration, also switch off the AI-dependent features, so that scheduled jobs do not attempt calls. [Content and AI switches](configure-command-centre.md#content-and-ai-switches) in Configure Command Centre says where each switch is. The main switches are these.

| Switch | Effect |
|---|---|
| Claude API key, or Bedrock API key, removed (and `ANTHROPIC_AI_API_KEY` cleared, if set) | No model call of any kind |
| Use Cases content switch off | No session judging, process mining or skill drafting; no prompt text sent to Anthropic by any Use Cases feature |
| Code classifier prompt option off | Code session classifier sends metadata only |
| Session descriptions off | No descriptions written; existing ones hidden |
| Human time off (Cowork, Code) | No estimates |
| Work Pulse off | No Work classifier, session descriptions, Work human time estimates, scheduled Work Pulse briefings, or first-time answer checks on Claude Cowork and ChatGPT sessions |
| Developer Pulse off | No Code session classifier, Code human time estimates, scheduled Developer Pulse briefing, or first-time answer checks on Claude Code and Codex sessions |
| Did the AI's answers work first time? off | No first-time answer checks; the panels are hidden |
| Classify ChatGPT prompts off | No ChatGPT prompt sent to the Work classifier; new ChatGPT work gets no tier, so it is also left out of session descriptions, human time estimates and Highlights. No first-time answer checks on ChatGPT sessions |
| Classify Codex sessions off | No Codex session sent to the Code session classifier, for Code human time estimates or for first-time answer checks |
| OpenAI Admin API key removed (and `OPENAI_ADMIN_API_KEY` cleared, if set) | No new ChatGPT or Codex activity arrives, so none reaches Anthropic. See [ChatGPT and Codex prompts in AI features](#chatgpt-and-codex-prompts-in-ai-features) for what stored prompts still feed |
| Highlights off | No Highlights drafts |
| Ask the data off (the default) | No questions answered; nothing sent |

With no key, the following continue to work in full:

- telemetry capture, the OpenAI sync and the Audit Log;
- personal-data detection and its alerts, without the confirmation step;
- intent detection, with alerts at each category's default severity;
- measured figures for every product, as far as each reports them: sessions, active time, commits, pull requests, lines, spend and session output;
- FinOps chargeback and Spend Review cost figures;
- the Skills and Connectors Board, the Weekly Digest and the Metrics Connector;
- use case tracking through codified skills;
- alerts to Slack and Microsoft Teams;
- retention, export and erasure.

Everything in the inventory stops, including governance reports, which are model-written. Figures that depend on the AI-judged kind of work, such as Spend Review's comparison with colleagues on the same work, lose that breakdown.

## Sub-processors and external services

Because Command Centre runs on infrastructure you control, under your keys, each external service it can call is one your organisation chooses and contracts with directly. The Command Centre project does not route any of this data through its own systems.

| Service | Role | Personal data involved | Contracted by |
|---|---|---|---|
| Anthropic (Claude API) | Model inference for the features in this document | Prompt excerpts as described per feature, display names where stated, pseudonymous ids; for Ask the data, the admin's question and the page figures it needs, which can include people's names, email addresses, departments, per-person figures, spend limits, names of files produced and use case phrases | Your organisation |
| Amazon Bedrock | Model inference, instead of the Claude API, if you choose it | The same as the Claude API | Your organisation, optional |
| Anthropic (Compliance API) | Source of Claude Chat history and of Claude Cowork and Claude Code sessions | Inbound only: Claude Chat prompts and metadata; Claude Cowork and Claude Code prompts, the first 50 words of each reply, and tool names; outbound key and cursors | Your organisation |
| Anthropic (Analytics API) | Source of daily per-person usage counts, the organisation's seat count and cost, and members' spend limits | Inbound only: each person's Anthropic user identifier, email address and daily activity counts; organisation seat count and cost by product, model and type; each person's cost by product, with their name and email address; each member's name, email address, spend limit, spend so far and any pending request for more usage; outbound key, dates and cursors | Your organisation, optional |
| Anthropic (Admin API, on the roadmap) | Source of a Claude Console organisation's cost when no Analytics API key is set | Inbound only: organisation cost by product, model and type, and each person's cost by product with their name and email address; outbound key and query parameters | Your organisation, optional |
| OpenAI (Compliance API) | Source of ChatGPT and Codex activity | Inbound only: each person's email address, prompts, names of attached files, reply models and times, skill and connector names, Codex turns and tool calls, and hourly cost; stored as described under [The OpenAI Compliance API pull](#the-openai-compliance-api-pull). Outbound: the key, workspace and organisation IDs and how far the sync has read | Your organisation, optional |
| Amazon S3 | Archive of expiring records, if you turn archiving on | The records being removed, including prompts | Your organisation, optional |
| Your hosting provider, if any | Hosting, for example AWS or Azure | All Command Centre data at rest | Your organisation |
| Slack | Weekly Digest, high-priority alerts, Highlights | Alert titles and explanations, which may name a person and, for intent alerts, can quote the prompt; administrator-edited Highlights text | Your organisation, optional |
| Microsoft Teams (Workflows webhook) | Weekly Digest, high-priority alerts | The same alert fields as Slack; digest content | Your organisation, optional |
| Email (your SMTP relay) | Weekly Digest, password reset | Recipient addresses; digest content | Your organisation, optional |
| GitHub | Developer Pulse shipping overlay | Commit author emails and logins received; stored as per-person daily commit counts, with unmatched authors listed for an administrator to map. Commit messages and pull request descriptions are read in memory to spot Claude Code's or Codex's attribution and are never stored; each closed pull request keeps only its times, whether Claude or Codex helped and its author's department | Your organisation, optional |
| Identity provider | Single sign-on; department sync (Microsoft Entra ID only) | Standard OIDC identity claims. With department sync on, inbound only: each directory user's email addresses, sign-in name and department, read through Microsoft Graph. Only the departments of people Command Centre already knows are stored; the rest is discarded | Your organisation, optional |

High-priority alerts sent to Slack or Teams carry the alert's title, its explanation (up to 500 characters in Slack and 2,000 in Teams), category, severity and time; Slack's also carry the alert type. The evidence field stored with an alert is removed before sending. For an intent alert, the explanation is the model's reasoning about the prompt and can quote it.

The Weekly Digest carries organisation-level figures, per-department counts, use case titles (with the owner identifier for any that have gone quiet), the title and severity of the most significant open alert, and the first 400 characters of the latest Developer Pulse briefing. Weekly Highlights carry names only if an administrator turns on the option to credit people, and only after the administrator has reviewed the draft.

There is no other model provider, no third-party AI service and no analytics or monitoring service that receives data from the running application. Operational logs, including the first 400 characters of any briefing reply refused by its checks, go to the Hub's own log. With Docker Compose that is `docker compose logs hub`; on a cloud, it is your cloud's log service, such as CloudWatch Logs on AWS.
