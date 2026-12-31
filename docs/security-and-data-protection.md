# Frontier Command Centre: Security and Data Protection

This document explains how Command Centre protects the data it holds on infrastructure you control. It covers who can sign in and what each person can see, how data is encrypted, what is captured and what is never stored, how long data is kept, how activity is audited, and how the product is built and maintained. Each control described has been checked against the application's source code.

Everything here applies however Command Centre is run. AI data flows are covered in [AI Data Flow and Sub-processors](ai-data-flow.md).

**Contents:** [Security model](#security-model) · [Identity and access](#identity-and-access) · [Authorisation](#authorisation) · [Application protections](#application-protections) · [Service authentication](#service-authentication) · [Data protection](#data-protection) · [PII and secret detection](#pii-and-secret-detection) · [Retention and deletion](#retention-and-deletion) · [Audit logging](#audit-logging) · [Logging, monitoring and alerting](#logging-monitoring-and-alerting) · [Vulnerability management and secure development](#vulnerability-management-and-secure-development) · [Threat model summary](#threat-model-summary) · [Incident response](#incident-response) · [Standards alignment](#standards-alignment)

## Security model

Command Centre consists of a web application (the Hub), an OpenTelemetry Collector and a PostgreSQL database. With the supported Docker Compose installation, all three run as containers on a machine you control; the Hub can instead use a managed PostgreSQL database. Claude clients on your organisation's machines (Claude Code and Claude Cowork) and Claude in Office/Google, from people's browsers, export telemetry to the collector, which forwards it to the Hub. The Hub itself pulls Claude Chat conversations and Claude Cowork and Claude Code sessions from Anthropic's Compliance API (Claude for Enterprise) and ChatGPT and Codex activity from OpenAI's Compliance API (ChatGPT Enterprise and Edu), each with a key you create with read access only.

Command Centre is a downstream observer. Activity reaches it only after a prompt has gone to Claude, ChatGPT or Codex, so it cannot block, alter or delay anything a person sends. Command Centre can flag, alert on, restrict access to and delete what it stores. Controls that must act before content reaches Claude, ChatGPT or Codex belong in Claude's and OpenAI's own administrative settings, your identity provider and your endpoint controls.

All data Command Centre stores remains on infrastructure you control. The Command Centre project operates no service in the data path and receives no telemetry from your deployment. The Hub makes outbound calls only to services you configure:

- the Anthropic API, for AI features and the read-only Compliance, Analytics and Admin API pulls (the Admin pull is on the roadmap);
- Amazon Bedrock in your AWS account, instead of the Anthropic API for AI features, if you choose it;
- OpenAI's API at `api.chatgpt.com`, and the download links it returns;
- your identity provider, and Microsoft Graph, read-only, when department sync is on;
- your SMTP relay;
- Slack webhooks and Microsoft Teams Workflows webhooks you supply;
- the GitHub API;
- your own Amazon S3 bucket, if you enable archiving.

![Trust boundaries](diagrams/Trust%20boundaries.png)

*Figure 1. Trust boundaries TB1 to TB6. Arrows show which side starts each connection.*

### Shared responsibility

| Area | Your organisation | Command Centre application | Anthropic and OpenAI |
|---|---|---|---|
| Network and edge | Network exposure and firewall, the HTTPS reverse proxy or load balancer, any web application firewall, DNS, egress control | Origin checks, body size limits, security headers, ingest rate limits | Not involved |
| Identity | Identity provider, MFA policy for SSO users, joiners and leavers, role assignment, keeping departments correct in the directory if you use department sync | Local accounts, password hashing, TOTP MFA, sessions, role checks on every route | The identity each person signed in to Claude or ChatGPT with, reported in telemetry and exports |
| Data at rest | Disk or database encryption and its keys, backups and access to them | Encryption of stored secrets and MFA seeds, hashing of sign-in, reset and connector tokens | Data in their own services, under your agreements with them |
| Data in transit | Certificates and TLS at your proxy, TLS on a managed database, SMTP relay TLS | Verified TLS to a managed database, HTTPS to outbound services | TLS on their APIs |
| Logging and monitoring | Keeping, alerting on and forwarding the containers' logs, SIEM | Access audit log, authentication events, System health, alerts | Anthropic Compliance API activity records |
| Content capture | Claude's telemetry settings and the read permissions on the OpenAI key, which decide what is sent | Detection, retention, access control and deletion of what arrives | Running their clients and APIs |
| Patching | Applying Command Centre releases, patching the host and its container runtime | Dependency management and fixes in each release | Their clients and APIs |
| Legal basis | Lawful basis, employee notices, DPIA, works council consultation | Retention, erasure, export and access controls that support them | Its own processing under your agreement |

## Identity and access

### Sign-in methods

People sign in with a local Command Centre account (email and password) or through single sign-on.

Single sign-on uses OpenID Connect with the authorisation code flow, PKCE (S256), `state` and `nonce`, implemented with the OpenID-certified `openid-client` library, and works with identity providers that implement OpenID Connect. Single sign-on has been tested with Google Workspace and Microsoft Entra ID. SAML is not supported; it is on the roadmap. The library validates the ID token's issuer, audience, expiry and nonce.

For signing in, the identity provider is trusted only to prove identity. With department sync on, Microsoft Entra ID is also the source of people's departments, as described below. Before any account lookup the ID token must show that the provider has verified the email: `email_verified: true`, or, for Microsoft Entra ID, which does not send that claim, the optional claim `xms_edov: true`. For Entra, add the optional ID token claims `email` and `xms_edov` to the app registration. The verified email must then match an existing Command Centre account with SSO enabled; an unknown email is refused and no account is created. Every SSO sign-in and refusal is written to the access audit log with its reason. The temporary PKCE, state and nonce values travel in a ten-minute encrypted cookie and are never stored on the server.

Department sync, which an administrator switches on, reads people's departments from Microsoft Entra ID through Microsoft Graph, read-only. At sign-in it reads the signed-in person's own department with the access token Microsoft returns for that sign-in (delegated permission `User.Read`, requested only while department sync is on); the token is used once, in memory, and is never stored or logged. The daily lookup uses an app-only token from the client credentials grant, made with the single sign-on app's existing client ID and secret (application permission `User.Read.All`, with admin consent); no new secret is stored. The daily lookup reads every user in the directory, with their email addresses, sign-in name and department. It keeps the department of people Command Centre already knows and discards the rest without storing it. Department sync writes departments only: it never changes single sign-on access or the role stored on an account, never creates an account, and never decides who may sign in. For an account that is not an admin, such as a manager, the department also sets which department's data the person can see, and an account that follows its department takes the role given to that department, so a department change made by the sync changes both; an administrator's access is unaffected. The preview shown before it is applied counts the people whose role would change, and from what to what. Switching department sync off and on again needs a new preview and Apply before anything changes. It runs after a sign-in has been authorised and is not awaited, so a failure cannot block or slow a sign-in; the person keeps their existing department and the failure is recorded for System health. A department an administrator set by hand is never overwritten. Every department change is recorded with its date and whether the directory or an administrator made it, and every department sync action an administrator takes is written to the access audit log.

### Passwords and multi-factor authentication

Local passwords are hashed with scrypt (N=32768, r=8, p=2, 64-byte output, 16-byte random salt) and compared in constant time. Every route that sets a password, and the server-side recovery tool, enforces a minimum of 12 characters.

Local accounts can enrol in TOTP multi-factor authentication (RFC 6238, compatible with standard authenticator apps), which issues ten single-use recovery codes stored only as SHA-256 hashes. After a correct password the user holds a five-minute encrypted pending cookie, and a session is issued only once a valid code is entered. Each code is usable once: the consumed time step is claimed in the database in a single conditional write, so a captured code cannot be replayed against any Hub instance. Disabling one's own MFA requires the account password, an administrator can turn off MFA for another account, which then signs in with its password alone, and each TOTP seed is encrypted at rest.

MFA is enrolled per user. SSO users authenticate under your identity provider's MFA policy.

### Sessions

A successful sign-in issues a 256-bit random token in an `HttpOnly`, `SameSite=Lax` cookie, marked `Secure` in production. The database stores only the token's SHA-256 hash, so a copy of the database cannot be used to sign in. A normal session ends after 8 hours unused or 24 hours after sign-in; a "remember me" session lasts 7 days with no idle timeout. Every request is checked against the database, and expired sessions are removed daily. Administrators can list active sessions (user, IP address, user agent, sign-in time) and revoke one or all of a user's sessions; a password change or reset ends all of that user's sessions.

### Brute-force protection

Sign-in and MFA verification are each limited to 5 attempts per minute per client address on each Hub instance. The address is taken from the `X-Forwarded-For` header, so have your proxy overwrite that header. Independently, 10 consecutive failed attempts, counting wrong passwords and wrong MFA codes alike, lock an account for 15 minutes; the lock is held in the database, so it applies across all Hub instances. The count resets on a completed sign-in: a correct password when no MFA step follows, or a correct MFA code.

### Password reset and recovery

Self-service reset requires SMTP to be configured. The token is 256 bits, stored only as a SHA-256 hash, valid for one hour, single use, and replaces any earlier unused token. The link is built only from the Hub's configured public URL, never from request headers; without one, no email is sent and the reason is recorded. The response is identical whether or not an account exists, and requests are limited to 5 per 15 minutes per client address, read from the same header, on each Hub instance.

A locked-out administrator is recovered with a tool run inside the Hub container (with Docker Compose, `docker compose exec hub node scripts/reset-admin-password.mjs`), which sets a new password, clears the lockout and ends that account's sessions. Running it needs access to the host, so it is limited to whoever administers the machine.

### How accounts come to exist

1. **First administrator.** On first start the Hub prints a one-time setup token in its log and stores only its hash. Claiming it deletes it in a single statement, so exactly one request can create the first administrator.
2. **Created by an administrator**, with a role and department.
3. **Auto-enrolled from telemetry.** When a person first appears in Claude telemetry, the Compliance API or OpenAI's Compliance API, an account is created with the `pulse` role, no usable password and SSO disabled. Observation alone never grants sign-in.

An auto-enrolled account becomes usable when an administrator sets a password or enables SSO for it, or when the person completes a self-service password reset, which also enables SSO for the account. Self-service activation is allowed only when another account on the same email domain already has a real password or SSO enabled.

## Authorisation

### Roles

Every account has one role. Signing in establishes identity only; each page and API route makes its own role decision on the server. Command Centre starts with the six below. An administrator can switch pages on or off for each role except `admin`, add roles that start from one of them, and give a department a role (never `admin`), on **Admin → Roles**.

A page added to a role beyond those of the role it starts from works as it does for a `manager`: it shows the whole organisation, not the person's own department. An added FinOps or Spend Review shows everyone's spend, and an added Users page opens any person's figures. So What, Team Coaching, the board pack, the Audit Log and prompt text stay limited to the person's own department, as they are for a manager, and an added My Pulse or My Developer Pulse shows only the person's own work. The role editor says this beside each added page.

A department's role goes to the accounts that follow their department, once that department is confirmed. The page asks first, with the number of people whose role will change, and the change is written to the access audit log.

| Role | Intended for | Can see | Cannot see |
|---|---|---|---|
| `admin` | Platform owners | Everything, including settings, security, the access audit log, all prompt text and, when it is on, Ask the data | Nothing withheld |
| `manager` | Department and AI programme leads | Dashboards, alerts, reports, Work Pulse and Developer Pulse, So What and Team Coaching for their own department, Work Pulse and Developer Pulse administration (not their settings), FinOps and Spend Review, Use Cases, prompt text for their own department (none until a department is set on their account) | System settings, security, the access audit log, Ask the data |
| `viewer` | Executives and analysts | Dashboards, alerts, reports, the Work Pulse and Developer Pulse overviews and department pages, Developer Pulse Value, Use Case Governance, the Board, their own Spend Review | The Audit Log, FinOps, the Users pages, So What, Team Coaching, Ask the data, administration |
| `pulse` | Individual contributors | Their own figures; Work Pulse and Developer Pulse for their department; the Board, which covers the whole organisation | Other departments' figures outside the Board, other people's prompt text, administration |
| `cowork` | Individual contributors | As `pulse`, Work Pulse only | As `pulse` |
| `code` | Individual contributors | As `pulse`, Developer Pulse only | As `pulse` |

Every role has the Skills and Connectors Board, and it shows the same organisation-wide figures to everyone, contributors included: the five people who use skills and connectors most, by name, with their counts and most used tools; how much each department uses them; the names of people who have used each entry; and the skills and connectors only one person uses, with that person's name and department. An entry an administrator or manager has restricted to a department is not named to contributors elsewhere; its uses still count in the totals. The use cases an entry is used in are named only to people whose role has the Use Cases page. The Board never shows prompt text or spend.

On every other page the contributor roles are scoped to the department on their account, which the server reads with the session on every request; a department supplied in a request cannot override it. A department that only the person's own telemetry has named gives no access and no department role until the directory or an administrator confirms it. Departments already on record when a Hub updates to 1.10.5 count as set by hand, unless they came from the directory. Contributors can see per-person figures, such as delegation depth and activity, for colleagues in their own department, but not other people's spend or prompt text. A person's spend is shown to them, administrators and managers only; the server does not send it to anyone else. The same goes for a department's spend when only one or two people spent it, and for spend by skill or subagent. Only administrators can create accounts, change roles or departments, manage secrets, revoke sessions, issue Metrics Connector tokens or erase a person's data.

### A role decision on every API route

Because every person seen in Claude or ChatGPT activity can hold a session, a valid session is never treated as permission. Each API route handler calls an explicit role check, and each route behind a page also checks that the caller's role has that page, so a page switched off is refused on the server and not only hidden from the menu. A test in the build pipeline fails the build if any handler lacks one and is not on a short list of exceptions, each recorded with its reason:

- token-authenticated machine endpoints;
- the sign-in, setup and reset flows;
- the health check;
- a write-only client error report;
- a few routes that act only on the caller's own account, or let any signed-in user submit or upvote a Skills and Connectors Board entry.

### Who can read prompt text

Prompt text is shown in full in the Audit Log and in Spend Review's session view, both restricted to administrators (all departments) and managers (their own department; none until a department is set on their account). Every read of prompt content there, allowed or refused, is written to the access audit log, as are prompt and personal-data downloads and the prompts shown on the Work Pulse audit and Classifier Health pages. **See prompt text** is its own setting on each role: with it off, the server leaves out prompts, replies, agent commands and the quotes and AI reasoning on alerts, and the Audit Log search matches message IDs only. AI-written summaries of sessions, Use Cases suggestions and skill drafts are not prompt text and still follow the page they are on.

Four other views show short prompt extracts beside other data: the capability log on the Work Pulse Overview page, a person's pending capability candidates, the Pulse administration view of an individual, and the evidence on personal-data alerts. On these the server applies the same rule: administrators see every extract, managers those for their own department, and a person sees their own candidates; everyone else receives the row with the text removed, so text a caller may not see never reaches the browser. Reads of another person's prompt text on these views are access-logged. AI-written session descriptions and the names of files people produced go to administrators and managers, and to each person for their own work; other roles receive counts only.

## Application protections

| Control | What it does |
|---|---|
| Authentication gate | Middleware refuses any request without a session cookie, except the sign-in, setup, reset and SSO flows, the session-status and sign-out endpoints, a write-only client error report, the health check and token-authenticated machine endpoints. Page addresses containing a dot, as static files do, also skip this check; API routes never do. Each handler then validates the session against the database. |
| Cross-site request check | A state-changing API request whose `Origin` names another host, or is `null`, is refused (403) before any other processing, including on sign-in and setup. Machine endpoints and the SSO flow are exempt. |
| Request size limits | 1 MB on the sign-in, setup, reset, MFA and SSO routes and the client error report; 50 MB on telemetry ingest. A declared size over the limit is refused (413) before the body is read. |
| Start-up checks | In production the Hub refuses to start if `CCC_ENCRYPTION_KEY` is missing or a known default, or if `Secure` cookies have been switched off without a second explicit override intended only for local development. |
| Security headers | HSTS (one year, `includeSubDomains`, `preload`); Content Security Policy with a per-request script nonce and `strict-dynamic`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`; `X-Frame-Options: DENY`; `nosniff`; `strict-origin-when-cross-origin` referrer policy; camera, microphone and geolocation disabled; `X-Powered-By` suppressed. The Content Security Policy is not sent on page addresses that contain a dot. |
| Error responses | Routes return fixed error text and log exception detail on the server, so stack traces and database errors are not returned to the caller. A build-pipeline test flags routes that return exception text. |
| Database queries | All queries go through a parameterised query builder; identifiers chosen at run time come from fixed allowlists, so no SQL text is built from request input. |
| Ingest rate limit | 600 requests per minute per Claude organisation from the collector on each Hub instance; the collector batches events before sending. |
| Health endpoint | Unauthenticated callers receive only a status value; version and database detail require a signed-in session. |
| Web application firewall | Not included. If you put one in front of Command Centre, exempt the Collector's telemetry path from rules that inspect request bodies: prompt text often resembles injection patterns, and a blocked batch is lost. |

The Hub container runs as a non-root user on a Node.js 22 Alpine image that carries the standalone production build rather than the full dependency tree.

## Service authentication

| Credential | Used by | How it is held | Notes |
|---|---|---|---|
| Bearer token (`OTEL_ENDPOINT_SECRET`) | Claude clients sending to the collector | `.env` with Docker Compose, or your secret store; distributed through Claude managed settings (Claude Code) and the monitoring settings in Claude's Organization settings (Claude Cowork, and Office agents → Monitoring for Claude in Office/Google). Claude in Office/Google sends from each person's browser, so the token in its settings reaches every user's browser. With Docker Compose the Hub also holds a copy for display only, shown to administrators on Admin → Ingestion, and never accepts it as a credential; each read is recorded in the access audit log | Rotate by replacing it where it is held, running `docker compose up -d` (a plain restart keeps the old value), and updating the token in Claude managed settings, the Claude Cowork monitoring settings and Office agents → Monitoring |
| Collector token (`CCC_COLLECTOR_TOKEN`) | Collector sending to the Hub | `.env` or your secret store, given to both services | Constant-time comparison; ingest fails closed in production when no credential is configured |
| Metrics Connector tokens | BI tools and MCP clients | 256-bit random, stored as a SHA-256 hash, shown once | Organisation-level aggregates only, never per-person data or prompt text; revocable by an administrator |
| Compliance Access Key | Hub reading Claude Chat, Claude Cowork and Claude Code sessions, and the activity feed when it is switched on | Encrypted in the database | Created by you with read scopes only; Command Centre makes only read requests |
| Claude API key | Hub AI features | Encrypted in the database, or from an environment variable | Removing it stops all model calls, unless you use Amazon Bedrock (remove the Bedrock API key) or the key is also set as `ANTHROPIC_AI_API_KEY` (clear that too, then run `docker compose up -d`) |
| Analytics API key, and Admin API key (on the roadmap) | Hub reading usage counts, the cost report and spend limits | Encrypted in the database | Created by you; Command Centre makes only read requests |
| OpenAI Admin API key | Hub reading ChatGPT and Codex activity from OpenAI's Compliance API | Encrypted in the database, or from the `OPENAI_ADMIN_API_KEY` environment variable | Created by you with read permissions; Command Centre makes only read requests. The key goes only to OpenAI's API, never to the download links it returns |
| GitHub token | Hub reading repository activity | Encrypted in the database | Read scope is sufficient |

The bearer token and the collector token authorise ingest only; they cannot call any other route and grant no sign-in. Identity in telemetry is reported by the client: a person's email and Claude organisation come from their Claude sign-in, and a department can be added as a resource attribute through your managed settings. For ChatGPT and Codex, the person is the email address OpenAI's export records against each prompt.

## Data protection

### Data inventory

Command Centre processes personal data about your employees to measure how teams work with AI. Your organisation is the controller of that data.

| Category | Examples | Default retention | Can it be switched off |
|---|---|---|---|
| People and accounts | Email, display name, department and its history (each change, its date and whether the directory or an administrator made it), role, Claude user identifier, OpenAI account identifier | Until erased | No |
| Prompts from Claude Cowork, Claude in Office/Google, Claude Code, ChatGPT and Codex | Text a person typed: first 4,000 characters plus a 250-character preview | 90 days on each product's window (Claude in Office/Google and ChatGPT follow Claude Cowork, Codex follows Claude Code), then content removed | Claude Code in its telemetry settings; Claude Cowork and Claude Code copies from the Compliance API by not configuring the Compliance Access Key; ChatGPT and Codex by not configuring the OpenAI Admin API key |
| Claude Chat prompts (Enterprise plan) | Text typed in Claude.ai, in full | 90 days, then content removed | Yes, by not configuring the Compliance Access Key |
| Claude Chat reply metadata | Model, counts of artifacts and generated files, and their titles and file names (names only, masked) | 90 days, then deleted | Yes, with Claude Chat capture |
| Security checks waiting to be made | The full text of a prompt, or the first 50 words of a reply, that matched a personal-data pattern or an intent category | Until the check is made, normally straight away. A check that fails is tried up to five times, then deleted. Retention and erasure delete it too | No |
| Claude Cowork and Claude Code reply openings | The first 50 words of Claude's final reply to each prompt, its word count, whether it contains code and the model; from the Compliance API (Enterprise plan) or from telemetry that carries replies | Same window as the prompt it answers, then the words removed | Partly: by not configuring the Compliance Access Key, and with Claude Code's `OTEL_LOG_ASSISTANT_RESPONSES` set to `0`. Command Centre has no switch for replies that Claude Cowork's telemetry carries |
| ChatGPT and Codex reply records and spend | ChatGPT reply model, time, and count and names of files listed (names only, masked; never the contents); the first 50 words of each ChatGPT and Codex reply, kept on the prompt it answered; skill and connector names; Codex turns (model, tokens, OpenAI's cost figures); Codex tool calls (tool name, whether it failed, whether it was a commit; the command only as described under Agent actions below); hourly cost per person, model and product | Same windows as the prompts, then deleted | Yes, with ChatGPT and Codex capture |
| Activity metadata | Session timing, active time, model, tokens, cost, tool names and outcomes, connector and skill names, uploaded and produced file names, names and addresses of files linked in Claude Cowork prompts | Message rows: content is cleared with the prompt, and the row stays until the person is erased unless Full purge is on. Claude Cowork, Claude Chat and ChatGPT session summaries until erased, with the names of files attached cleared once the session is past its window | Claude Code tool detail depends on client settings |
| Agent actions | Each action Claude Code, Claude Cowork and Codex take: the tool, the command, file or web address (recognised passwords, keys and personal data hidden; server addresses kept), the reason Claude gave, whether it ran and who or what decided, the helper agent, and the machine when Claude Code sends it | Same window as the prompts they came from, then deleted | Yes, off by default |
| Features built from a spec | For each Claude Code and Codex session: the approach, the step reached and the feature's folder name (personal data masked); never what the files say | Same window as Claude Code prompts, then deleted | No. With Claude Code's detailed tool telemetry off, its folder names come only from OpenSpec and Kiro commands that include one |
| Code metrics | Lines added and removed, commits, pull requests, edit decisions | 90 days; weekly aggregates 400 days | Yes, client metrics setting |
| AI-judged results | Delegation tier and kind of work, whether each answer worked first time and why not, session descriptions, use case matches, hand-work time estimates, briefings, drafted skills | Mostly for the same period as the prompts they came from; briefings, Claude Cowork session estimates, use cases and skill drafts until deleted | Yes, per AI feature |
| So What decisions and Team Coaching actions | Per team: the card decided or action marked done, the figures as they stood that day, an optional note, and the email of the admin or manager who did it | Not time-limited | No |
| Ask the data question log | Each question, the asking admin's email, the page it was asked from, the lookups that ran, the outcome, tokens and cost; never the answer | 90 days by default, set on Admin → Ask the data | Yes, off by default |
| Alerts | PII, intent, cost and system alerts | Resolved and dismissed 90 days; open kept, but any words from a prompt, and the AI's explanation of it, go when the prompt does | Per alert type |
| Finished page figures | The figures shown on organisation-wide pages, with people's names and spend, saved so every copy of the Hub shares them; no prompt text, except the names of scheduled tasks in Spend Review | About two hours, and cleared at once when a person is erased | No |
| GitHub overlay | Daily commit and merged pull request counts per repository; daily commit counts per person; up to 50 commit authors it could not match, by GitHub login or email, replaced at each sync; for each closed pull request, its number, its opening, closing and merge times, whether Claude or Codex helped and its author's department | Same period as Claude Code data | Yes, no GitHub token |
| Audit and authentication logs | Who read or changed what, sign-ins, lockouts, role changes | Kept indefinitely | No |
| Operational errors | Error messages and stack traces | 90 days, then stack traces removed | No |
| Telemetry in transit | Batches awaiting delivery, in the Collector's disk queue | Until delivered | No |
| Archive copies | Rows due for removal, in your Amazon S3 bucket | Your bucket's lifecycle | Yes, off by default |
| Secrets and settings | API keys, webhooks, SSO client secret, feature settings | Until removed | Per secret |

Everything except the collector queue and archive copies is held in the PostgreSQL database.

For Claude, what Command Centre receives is decided by Claude's own telemetry settings: for Claude Code, the settings you distribute through Claude managed settings; for Claude Cowork and Claude in Office/Google, the monitoring settings in Claude's Organization settings. Claude Code sends prompt text only when prompt logging is enabled; without it the Hub receives a redaction marker, and the Audit Log, PII detection and the AI features that read prompts lose their input. With detailed tool telemetry enabled, Claude Code sends tool parameters that can include file content Claude writes and exact shell commands. Claude Cowork includes prompt text and tool parameters in its telemetry unless the device setting `otlpContentCapture` says otherwise; sessions in Anthropic's cloud send prompts redacted. That data travels over TLS to your Collector, waits in its disk queue until delivered, and is read in memory by the Hub. From those logs and metrics the Hub keeps the prompt, the first 50 words of Claude Code's or Claude Cowork's reply where it is sent, the tool, connector and skill names, whether each call succeeded and how long it took, whether a commit was made, an output's file name, and the folder name of a feature built from a spec. While Agent actions is on it also keeps the command, file or web address of each action, the reason Claude gave for it and the machine it ran on, with the passwords, keys and personal data it recognises hidden. It discards the rest. If you prefer that Claude Code's tool parameters never leave the client, leave its detailed tool telemetry off; Command Centre then loses per-prompt commit counts and connector tool names for Claude Code. Claude in Office/Google sends traces that include each tool call's input and output, which hold document content, and the document's address. The Hub keeps the prompt, the model and tokens, the tool's name, outcome and duration, and the file name of a document Claude changed. It discards the rest.

With a Compliance Access Key (Claude for Enterprise), the Hub also reads Claude Cowork and Claude Code session transcripts from Anthropic's Compliance API. These hold Claude's replies and tool inputs and results in full. The Hub keeps the prompts a person typed, the first 50 words of each reply and, for a session telemetry never sent, the tool names and outcomes; it discards the rest of each transcript once read.

For ChatGPT and Codex, what Command Centre receives is decided by the read permissions on the OpenAI Admin API key. It reads four logs from OpenAI's Compliance API (conversation messages, Codex logs, Codex turns and costs), keeps only what the inventory above lists, and discards the rest of each file once read.

### What Command Centre never stores

- The AI's full replies, from any product. For Claude Cowork, Claude Code, ChatGPT and Codex only the first 50 words of each reply are kept, with its word count, whether it contains code and the model. For Claude Chat only the model, the counts of artifacts and generated files, and their titles and file names are kept, and for ChatGPT replies also the time, and how many files are listed on them and their names. Names are names only, never a folder or content, with personal data masked.
- Ask the data's answers. The question is logged, the answer is not.
- What file tools read or write, the output of commands, and what is sent to or returned by a connector. The commands themselves, and the files and web addresses agents act on, are stored only while an administrator has Agent actions switched on, with the passwords, keys and personal data Command Centre recognises hidden. Recognition works on how secrets are usually written, so an unusual one could be missed: treat these records as sensitive. The Collector supplied with Command Centre forwards traces only so that Claude in Office/Google's activity arrives; the Hub accepts traces from Claude in Office/Google alone, ignores any others, and never stores their tool inputs or outputs or a document's address.
- Commit identifiers, commit messages, pull request titles or descriptions, or code from GitHub. Messages and descriptions are read in memory only, to spot Claude Code's or Codex's attribution.
- Plain passwords, session tokens, reset tokens, setup tokens, recovery codes or Metrics Connector tokens; each is stored only as a one-way hash.
- Secrets in plaintext.
- Anything in the project's own systems: no telemetry, usage data or heartbeat is sent to the project's maintainers.

### Encryption in transit

| Path | Protection |
|---|---|
| Browser to Hub | HTTPS at the reverse proxy or load balancer you put in front of the Hub; the Hub sends HSTS. Plain HTTP is for local use only and needs two explicit cookie settings |
| Claude client to Collector | HTTPS at your proxy or load balancer, bearer token |
| Collector to Hub | Over your private network (with Docker Compose, the containers' own network); separate bearer token. Use HTTPS if they run on different hosts |
| Hub to database | Chosen automatically: any database other than the bundled one gets TLS with the certificate verified; the bundled database, inside the containers' own network, gets none. `CCC_PG_SSL` overrides this (`require`, `disable` or `no-verify`) |
| Hub to the Anthropic API, Amazon Bedrock, GitHub API, Slack, Microsoft Teams and Amazon S3 | HTTPS with certificate validation; Slack and Teams webhook URLs must be HTTPS |
| Hub to OpenAI's API | HTTPS with certificate validation. Export files are fetched from short-lived download links over HTTPS only, without the admin key |
| Hub to identity provider | HTTPS when the issuer URL you configure uses HTTPS |
| Hub to Microsoft Graph (department sync) | HTTPS with certificate validation |
| Hub to SMTP relay | Implicit TLS on port 465; STARTTLS on other ports when the relay offers it |

### Encryption at rest

Command Centre does not encrypt the database files or the Collector's queue itself. Use disk encryption on the host, or a managed database that encrypts at rest, and encrypt backups the same way.

The application also encrypts two kinds of data before they reach the database, so a dump or snapshot alone does not expose them:

- every secret entered in the administration pages: Anthropic keys, the Amazon Bedrock API key, the Compliance Access Key, the OpenAI Admin API key, the GitHub token, the SSO client secret, the SMTP password, Slack and Teams webhooks and archive credentials;
- each user's TOTP seed.

Both use AES-256-GCM with a key derived from `CCC_ENCRYPTION_KEY`, and any value found unencrypted at start-up is encrypted then. Secret values are masked whenever settings are read, so a stored secret is never returned to the browser in full.

`CCC_ENCRYPTION_KEY` is held apart from the database: in `.env` with Docker Compose, or in your secret store. It also seals the short-lived MFA and SSO sign-in cookies. `CCC_ENCRYPTION_KEY` must not change once data is stored, because stored secrets and MFA seeds can be read only with the key they were saved under. An undecryptable secret is recorded as an error and shown on the System health page.

### AI processing

Command Centre's measured figures are computed without AI. A defined set of features sends selected data to the Anthropic API under your organisation's Claude API key, or to Amazon Bedrock in your AWS account, including briefings, reports, delegation classification, session descriptions, use case judging and mining, skill drafting, intent assessment and the PII confirmation check. Ask the data, off by default and for admins only, sends an admin's question and the page figures needed to answer it, which can include people's names, email addresses, departments and per-person figures, names of files produced and use case phrases, but no whole prompt. [AI Data Flow and Sub-processors](ai-data-flow.md) lists every feature, what it sends and stores, and how to switch it off.

## PII and secret detection

Every prompt is checked at ingest, in full before any truncation, against 20 patterns:

- **Personal data:** email addresses; UK, US and Brazilian phone numbers; UK National Insurance numbers; US Social Security numbers; Brazilian CPF and RG numbers; payment card numbers; IBANs; IP addresses; dates of birth; passport numbers.
- **Secrets**, in their common forms: API keys, AWS access keys, GitHub tokens, JSON Web Tokens, private key headers, database connection strings and labelled passwords or secrets.

The number and identifier patterns carry token boundaries so that identifiers inside longer strings (record identifiers, hashes, timestamps) do not match. Card numbers must pass the Luhn checksum and CPF numbers their check digits.

A match flags the message in the Audit Log and raises an alert; on Claude Cowork, Claude in Office/Google, Claude Code, ChatGPT and Codex prompts, a repeat of the same identifier type for the same person in the same tool within 24 hours is flagged without a further alert. Seven patterns identify a value by shape alone: National Insurance number, UK, US and Brazilian phone numbers, IBAN, IP address and US Social Security number. For these, on Claude Cowork, Claude in Office/Google, Claude Code, ChatGPT and Codex prompts, a Claude call first asks whether the match is genuinely that identifier in context. A dismissed match raises no alert but stays flagged, with the dismissal and a one-sentence reason recorded. Every failure of the check (no key, an error, a timeout, an unexpected answer) raises the alert as normal, so a failed check never silences an alert. A wrong dismissal would, but the message stays flagged. The other thirteen patterns are identified by a checksum, a distinctive prefix, a required label or, for email addresses, an unambiguous format.

Detection also covers twelve intent categories, among them data exfiltration, credential harvesting, access escalation, policy evasion and destructive actions, with an AI severity assessment that takes account of your acceptable use policy where one is configured. Like PII detection, it flags and alerts; it cannot stop a prompt.

High-priority alerts sent to Slack or Teams carry the alert's title, explanation, category, severity and time (and, in Slack, its type), with a link back to the Alerts page; the stored evidence is removed before sending. For an intent alert, the explanation is the model's assessment of the prompt and can quote it. Weekly Highlights drafts are built from work items with URLs, file paths and detected personal data masked, and an administrator reviews each draft before it is sent.

## Retention and deletion

### Retention windows

A retention job runs daily in a single database transaction, so a run either completes across all tables or changes nothing. Administrators set each window except the weekly history, with a minimum of seven days.

| Data | Default window |
|---|---|
| Claude Cowork and Claude in Office/Google prompts and activity messages | 90 days |
| Claude Code prompts, metadata and metrics | 90 days |
| Claude.ai chat prompts and reply metadata | 90 days |
| ChatGPT prompts, reply records, conversation times and spend | The Claude Cowork window, 90 days |
| Codex prompts, turns, tool calls and spend | The Claude Code window, 90 days |
| Agent actions | The Claude Cowork or Claude Code window of the session they came from, 90 days |
| Raw telemetry events | 30 days |
| Anthropic Compliance API activity events | 365 days |
| Operational errors | 90 days |
| Resolved and dismissed alerts | 90 days |
| Daily analytics snapshots | 365 days |
| Weekly metrics and use case history | 400 days |
| Ask the data question log | 90 days, set on Admin → Ask the data; removed each time a question is asked rather than by the daily job |

In **strip** mode, the default, rows keep their metadata but lose their content: prompt text is replaced with a fixed marker, and full text, tool previews, PII dismissal reasons, output file names, the names and addresses of linked files, and reply openings are cleared. In **purge** mode the rows are deleted. In both modes, AI-derived records tied to expired messages (classifications, capability events, session descriptions, use case judgements), agent actions, and metadata-only tables such as chat reply metadata are deleted.

These are not time-limited:

- people and accounts;
- Claude Cowork, Claude Chat and ChatGPT session summaries (their attached file names are cleared once the session is past its window, in both modes);
- in strip mode, message, telemetry, Activity Feed and error rows without their content, and daily Claude Cowork totals;
- the use case register and drafted skills;
- coaching acknowledgements, So What decisions and Team Coaching actions;
- each person's first date and first meaningful date on Work Pulse and Developer Pulse, which So What's waves are measured from (dates only, copied before retention deletes the prompts and sessions they come from);
- Skills and Connectors Board entries;
- both logs.

Of these, records tied to a person are removed by erasure. Use cases are archived by an administrator or manager rather than deleted; Board entries, and skill drafts that have not been downloaded, are deleted by an administrator or manager. The two logs are kept. The chat pull never imports messages older than the chat retention window, so content removed by retention is not re-imported. The OpenAI sync likewise never imports a record older than the Claude Cowork window (ChatGPT) or the Claude Code window (Codex).

### Archive before purge

Archiving to your Amazon S3 bucket is off by default; Azure Blob Storage and Google Cloud Storage are not yet supported. When it is on, rows due for removal are written as compressed JSON Lines, with a manifest, before anything is deleted. An archive holds:

- prompts and activity messages, raw telemetry, Compliance activity and operational errors;
- Claude Code's model calls, their daily totals, metrics and sessions, and Claude Cowork's daily totals (purge mode only, as strip mode keeps them). One day's totals can be in more than one archive: use the earliest, which has the whole day;
- the metadata kept for Claude Chat replies, and ChatGPT and Codex replies, turns, actions, spend and conversation times;
- skill and connector use, agent actions and features built from a spec;
- AI-judged results: delegation tiers, session kinds of work, capability events, skill runs, session descriptions, use case judgements and which sessions had their answers judged;
- resolved and dismissed alerts, daily analytics snapshots and the GitHub counts;
- weekly metrics and use case history past 400 days.

It leaves out the lists that stop telemetry being counted twice, the running totals behind cumulative metrics, security checks still waiting to run, and the rolling 7-day and 30-day figures, which are worked out again on each run. Two things are cleared without a copy: the names of files attached in a session, and the prompt's words, with the AI's explanation of them, on an alert that is being kept.

Each table has its own folder, with separate folders for Claude Code, Claude Chat and Codex where they have their own periods. A large table is split into numbered files. File names carry the cut-off date and time in UTC, so a second run on the same day adds files and never replaces the first run's. The manifest lists every file and the rows copied from each table. In strip mode a row is copied once, before its words are removed.

If the copy fails, nothing is deleted. The failure shows on System health, and the clean-up tries again after an hour, writing its files again under new names; files the failed run had already written stay in the bucket.

The copy is taken before the deletion, so a record that arrives or becomes due in between is not in it at first. Before the deletion is final, the clean-up counts the records removed from each table, apart from the weekly metrics. If that is more than were copied, it copies the rest and writes the manifest again, so use a run's latest manifest; if some still cannot be copied, it undoes the deletion and tries again after an hour. A record can be in the archive more than once. It counts records and does not match them one by one, so in rare cases a record that changed or arrived in between can be deleted without its latest version in the archive. The archive authenticates with credentials that you create, stored encrypted. Apply your own encryption, access policy and lifecycle to the bucket.

### Erasure and export of a person's data

An administrator can export a monitored person's data as JSON, and erase that person. The export covers:

- their person record;
- their Claude Cowork, Claude in Office/Google and Claude Code prompts and activity messages, with the openings of Claude's replies;
- their Claude Chat prompts and the metadata kept for Claude's replies;
- their ChatGPT and Codex prompts with their reply records, conversation times, Codex turns and tool calls, and hourly costs;
- the actions their AI agents took, where Agent actions recorded them;
- the features they built from a written spec;
- the use cases their sessions were matched to, with Claude's reason;
- telemetry events, Compliance activity, analytics snapshots and alerts.

Erasure deletes the person's monitoring record and every record keyed to them in one transaction; if any step fails, nothing is deleted and the failure is recorded. In closed FinOps months, saved reports, coaching actions, decisions, questions to Ask the data and alerts about no one person, their name becomes "Erased person"; the amounts stay as they were. Questions they asked themselves are deleted. A build-pipeline test fails when a new table carrying a person identifier is not covered. The access audit log keeps a record of the erasure (who, when, and the erased person's identifier and email) as evidence.

Erasure removes stored data; a person's Claude client continues to send telemetry until it is stopped at the client or in Claude's administrative settings. The OpenAI sync also carries on: it imports the person's new ChatGPT and Codex activity, and if the OpenAI key is removed and added again it starts again from up to 30 days back and imports their earlier activity too. With Anthropic's Compliance API connected, a Claude conversation of theirs that is still going can bring back its earlier messages, within the retention window. To prevent all of this, add the person's email to the exclusion list on **Admin → Ingestion** before you erase them. The GitHub sync follows the list too; a commit that shows only a GitHub login is recognised as theirs when another recent commit pairs that login with a listed address. Sign-ins and admin actions are still recorded while Anthropic's Activity Feed is on. A person's sign-in account is removed separately, by deleting the account in user administration.

## Audit logging

The **access audit log** records reads of prompt content and the main reads and changes of sensitive data. Refusals are recorded for the Audit Log, Spend Review, So What, Team Coaching, the user list, erasure and Ask the data, among others, but not for alerts, the Dashboard page, reports, FinOps or settings. Creating or revoking a Metrics Connector token is not recorded, and nor are reads of most Pulse pages. It covers:

- prompt content reads in the Audit Log and Spend Review;
- event and alert lists, the Dashboard and its briefing, alerts resolved, dismissed or deleted;
- report generation;
- settings reads and writes, including the archive, GitHub, intent categories and tiers (setting names only, never values), and secret removal;
- user lists and erasure, clean-ups run by hand, and clearing the Audit Log and alerts;
- FinOps, Spend Review and cost centres;
- Weekly Highlights, skill drafting and Ask the data questions;
- So What and Team Coaching;
- Board deletions and SSO sign-ins.

Each entry holds the actor's identifier and email, client address, resource, action, outcome, detail and time. Database triggers reject any update or delete, so entries cannot be altered or removed through the application. Only administrators can read it, filtered by actor, resource, action and date, and export it to CSV.

The **authentication event log** records sign-ins and failures, lockouts, MFA failures and changes, password reset requests and completed resets, password and role changes, SSO changes, session revocations, account deletions and ingest authentication failures. It is kept in the database, in the `auth_events` table; the administration area does not show it.

## Logging, monitoring and alerting

The Hub and Collector write their logs to standard output and standard error; with Docker Compose, `docker compose logs` shows them. Keeping those logs, alerting on them and forwarding them to your monitoring or SIEM are yours to set up.

Within the application, failures of scheduled jobs and ingest, rejected integration keys and unreadable secrets are recorded and shown on the System health page. Optional alerts cover job failures, unreadable secrets and telemetry silence. A silence alert means no data from Claude Cowork, Claude Code, Claude Code metrics, ChatGPT or Codex, each watched on its own, for three working hours by default. ChatGPT and Codex are not watched while the OpenAI sync is paused. Any high or critical alert can be forwarded to a Slack or Microsoft Teams channel you nominate within the hour.

## Vulnerability management and secure development

Every change pushed to the main branch or proposed in a pull request runs through a build pipeline. It scans the repository for secrets, failing on a finding, and runs CodeQL static analysis. Every change to the application is also linted, tested with the full automated suite against PostgreSQL 16 and built for production. The suite includes the security tests described above: a role check on every API route, no exception text in responses, erasure coverage of every person identifier, the secrets registry, the password policy and the PII confirmation list.

Dependabot security alerts are on for this repository. Dependabot proposes security fixes and base-image updates; each is tested before release. Advisories that do not affect Command Centre are recorded, each with its reason, in `osv-scanner.toml`. The OpenSSF Scorecard checks the repository's practices on every change to the main branch and weekly. The licences of the libraries Command Centre uses are listed in THIRD-PARTY-NOTICES.md.

## Threat model summary

The table summarises the principal threats at each trust boundary and the controls that address them.

| Boundary | Principal threats | Main mitigations |
|---|---|---|
| Browser to Hub | Credential stuffing, session theft, cross-site requests, privilege escalation, prompt-text disclosure | scrypt, account lockout, TOTP or IdP MFA, hashed `HttpOnly` sessions with idle and absolute expiry, Origin check, nonce-based CSP, role check on every route, department scoping, logged prompt reads |
| Claude client to Collector | Forged or flooded telemetry, misreported identity | Bearer token, TLS at your proxy, ingest rate and size limits |
| Collector to Hub | Interception, replay, oversized payloads | Separate bearer token, the containers' private network (HTTPS if they run on different hosts), fail-closed ingest, duplicate events ignored |
| Hub to Anthropic, OpenAI and others | Key leakage, exposure of content sent to AI | Keys encrypted and masked, HTTPS, request timeouts, per-feature switches |
| Hub to database | Backup or credential theft, audit tampering | Disk encryption you provide, verified TLS to a managed database, the bundled database not exposed outside the containers' private network, encrypted secrets and MFA seeds, append-only audit triggers |

## Incident response

Detection draws on the access audit log, authentication events, active sessions, alerts and System health. To contain an incident, your team can:

| Situation | Action |
|---|---|
| Suspicious session or account | Revoke sessions; reset the password, change the role or delete the account; review the actor's access audit entries and check for new administrators and changed settings. Check Metrics Connector tokens on Admin → System, because creating or revoking one is not logged |
| Locked-out administrator | Run the recovery tool in the Hub container |
| Bearer token exposed | Set a new `OTEL_ENDPOINT_SECRET`, run `docker compose up -d`, and update Claude managed settings, the Claude Cowork monitoring settings and Office agents → Monitoring in Claude's Organization settings (see [Troubleshooting and FAQ](troubleshooting.md#settings)) |
| Collector token exposed | Replace `CCC_COLLECTOR_TOKEN` for both services and run `docker compose up -d` |
| Connector or third-party key exposed | Revoke it at source (Anthropic, Claude.ai, OpenAI, GitHub, Slack, Microsoft Teams) or in the administration area, then remove it from Command Centre, which also resets that integration's sync state |
| Stop AI processing | Remove the Claude API key, or the Bedrock API key if you use Amazon Bedrock. If the key is also set as `ANTHROPIC_AI_API_KEY`, clear that too and run `docker compose up -d`. Or switch off individual features |
| Stop telemetry intake or restrict access | Stop the collector (`docker compose stop otel-collector`), or restrict who can reach it at your firewall or proxy |
| Preserve evidence | Export the access audit log, save the containers' logs and back up the database before remediation |

Regulatory notification decisions, including GDPR breach notification and any DORA obligations, rest with your organisation as controller.

## Standards alignment

The table describes how Command Centre's controls support your own compliance with each framework.

| Framework | How Command Centre supports it |
|---|---|
| GDPR and UK GDPR | Data held on infrastructure you control, in the location you choose; configurable retention; per-person export and erasure with an audit record; role and department access control with access logging; PII detection; a page to record your DPO and DPIA. Lawful basis, employee transparency and the DPIA remain yours. |
| ISO/IEC 27001:2022 | Supports Annex A controls on access and authentication, privileged access, logging and monitoring, cryptography, data masking, information deletion, secure development and vulnerability management. |
| ISO/IEC 42001:2023 | AI-judged figures labelled apart from measured ones; AI outputs validated (numbers checked against source data, fixed reply formats, refused replies not stored); removing the Claude API key, or the Bedrock API key, wherever it is set stops all AI processing; your AI governance declarations recorded for reporting. |
| EU AI Act | Records and reports your risk classification and transparency notice for your AI deployment. Command Centre's own AI judges the depth of work individuals delegate to Claude, ChatGPT and Codex, so your organisation should assess with legal advice whether its use of per-person figures falls within the Act's provisions on AI used to monitor or evaluate workers. |
| DORA (EU 2022/2554) | Supports ICT risk management through audit logging, monitoring and alerting. Resilience and backups depend on how you run Command Centre; a managed cloud database adds failover and point-in-time recovery. |

Command Centre can generate report sections for GDPR, the EU AI Act, ISO/IEC 27001 and ISO/IEC 42001 from your recorded declarations and its own data, including PII detection counts, retention settings and open gaps.
