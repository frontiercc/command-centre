# Frontier Command Centre: Connect Claude

How to send Claude Code, Claude Cowork and Claude in Office/Google telemetry to Command Centre, for any installation: Docker on one machine, or a deployment on AWS or Azure. Claude Chat needs no client settings: on Claude for Enterprise, Command Centre reads its conversations from Anthropic's Compliance API, using the Compliance Access Key entered under **Admin → Access & Keys**. To connect ChatGPT and Codex, see [Connect ChatGPT and Codex](configure-command-centre.md#connect-chatgpt-and-codex).

**The quickest way:** open **Admin → Ingestion** in Command Centre. The page's **Connect Claude** panel shows the collector address and, with Docker, the bearer token, and copies the Claude Code settings for you, filled in. The rest of this guide explains each setting and the other ways to distribute them.

You need two values:

| Value | Where it comes from |
|---|---|
| The collector address | With Docker on your own machine, `http://localhost:4318`. For an organisation, the HTTPS address you serve the collector on, such as `https://otel.your-company.com`. Enter it with **Edit** on Admin → Ingestion |
| The bearer token (`OTEL_ENDPOINT_SECRET`) | With Docker, shown on **Admin → Ingestion**, printed by the setup command and kept in `.env`. On AWS or Azure, Admin → Ingestion does not show it: use `OTEL_ENDPOINT_SECRET` from your secret store, such as Secrets Manager on AWS or Key Vault on Azure. Claude sends it as `Authorization=Bearer <token>`. |

People's machines send telemetry to the collector, so for an organisation the collector must be reachable from them over HTTPS, for example through a reverse proxy such as Caddy in front of port 4318.

To change the bearer token, or check that the collector accepts it, see [Troubleshooting and FAQ](troubleshooting.md#settings).

## Claude Code settings

These settings turn on Claude Code's telemetry and point it at your collector:

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otel.your-company.com",
    "OTEL_EXPORTER_OTLP_HEADERS": "Authorization=Bearer <your bearer token>",
    "OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE": "delta",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_LOG_TOOL_DETAILS": "1",
    "OTEL_LOG_USER_PROMPTS": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_SERVICE_NAME": "claude-code"
  }
}
```

| Variable | Value | Why Command Centre needs it |
|---|---|---|
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` | Turns telemetry export on |
| `OTEL_LOGS_EXPORTER` | `otlp` | Prompts, model requests, tool results, skills used |
| `OTEL_METRICS_EXPORTER` | `otlp` | Engaged time, lines changed, commits, pull requests, edit decisions |
| `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` | `delta` | Recommended: each point is the increase since the last, which Command Centre adds together |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` | The collector listens for OTLP over HTTP only |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Your collector | Destination |
| `OTEL_EXPORTER_OTLP_HEADERS` | Bearer token | The collector rejects requests without it |
| `OTEL_LOG_USER_PROMPTS` | `1` | Prompt text for the Audit Log, PII and intent detection, the classifiers and use case judging |
| `OTEL_LOG_TOOL_DETAILS` | `1` | Connector and skill names, AI-assisted commit counts, and the features built from a written spec |
| `OTEL_SERVICE_NAME` | `claude-code` | Names the client, so Command Centre files its events under Claude Code |

Set delta explicitly, even where it is already the client's default, so that no local setting can change it. A client that sends cumulative running totals is counted correctly too: Command Centre works out the increase since the client's previous report. Command Centre needs no change to the clients' default export intervals.

## Optional and privacy-relevant settings

`OTEL_LOG_USER_PROMPTS` is the most important choice here. Without it, prompts arrive redacted: Command Centre still counts them, but the Audit Log, PII and intent detection, use case judging and process suggestions cannot work on them, and the Code session classifier works from metadata alone. It also counts the notes Claude Code writes to itself when a helper agent finishes, because it recognises those by their text. Decide it with your data protection officer, alongside the retention periods and the switches that control which features read prompt text. This setting controls telemetry only. If you save a Compliance Access Key, Command Centre also reads Claude Code and Claude Cowork sessions from Anthropic, and stores their prompts and the first 50 words of replies whatever you set here.

`OTEL_LOG_TOOL_DETAILS` sends tool parameters and the names of your organisation's own skills. Command Centre keeps from the parameters only a connector's name and the name of the connector tool used, the fact of a commit (never its identifier), and, when Claude writes a spec, plan or task file, the feature's folder name. While an administrator has [Agent actions](configure-command-centre.md#agent-actions) switched on, it also keeps the command, file or web address of each action and the reason Claude gave, with the passwords, keys and personal data it recognises hidden. It never stores what Claude's file tools read or write; text typed into a command is kept as part of the command. You can leave it unset at the cost of connector and organisation skill names in Claude Code, AI-assisted commit counts, most names of features built from a spec, and the commands in Agent actions.

`OTEL_RESOURCE_INCLUDE_HOST` set to `1` makes Claude Code (2.1.326 or later) send the name and identifier of the machine it runs on. Command Centre uses it only in Agent actions, to show where a command ran. Leave it out if you do not use Agent actions.

`OTEL_LOG_ASSISTANT_RESPONSES` controls whether Claude Code sends the text of Claude's replies. When it is unset, Claude Code follows `OTEL_LOG_USER_PROMPTS`, so with the settings above replies are sent. Command Centre keeps only the first 50 words of the final reply to each prompt, with its word count, whether it contains code and the model, and shows them under the prompt in the Audit Log; it discards the rest of the text and a helper agent's replies. Set `OTEL_LOG_ASSISTANT_RESPONSES` to `0` to keep prompts but send no reply text. This too controls telemetry only: with a Compliance Access Key saved, Command Centre still reads the first 50 words of replies from Anthropic. Do not turn on tool-content logging or tracing for Claude Code; Command Centre reads traces only from Claude in Office/Google and ignores Claude Code's.

Command Centre reads a `department` attribute when a Claude Code client sends one, which is an alternative to loading departments by CSV. Add it to the same `env` block with the `OTEL_RESOURCE_ATTRIBUTES` variable, for example `"OTEL_RESOURCE_ATTRIBUTES": "department=Finance"`; Claude Code attaches the value to every event and metric it exports. The variable takes comma-separated `key=value` pairs, and a value may not contain spaces, commas, semicolons, double quotes or backslashes. Anthropic's guidance is to percent-encode such characters (a space as `%20`), so for a department name with a space, check on one machine that the name appears in Command Centre as intended before rollout. Command Centre takes the value when it first sees a person and never overwrites a department already recorded for them. It gives the person no access to that department until an administrator confirms it on **Admin → Access & Keys**. With single sign-on through Microsoft Entra ID, [department sync](configure-command-centre.md#department-sync) can set departments from the directory instead. Because the value differs by group, deliver it through a managed settings file or MDM profile per group: the managed settings in Claude's Organization settings apply identically to everyone in the organisation. Claude Cowork's telemetry settings carry no custom attributes, so load departments by CSV for people who use only Claude Cowork: under **Admin → Ingestion → Pre-populate users**, one line per person in the form `email,display_name,department`.

## Distributing the settings centrally

Distribute the settings centrally, so that a token change reaches everyone. Claude Code offers the following mechanisms; all three sit in the highest-precedence tier of its settings, where no user or project setting can override them.

- **Server-managed settings in Claude's Organization settings.** On Claude for Teams and Claude for Enterprise, an Owner or Primary Owner pastes the JSON above into **Organization settings → Claude Code → Managed settings** on claude.ai. Clients signed in with the organisation's Claude for Teams or Claude for Enterprise login fetch the settings at startup and check for changes hourly; telemetry exporter settings take effect when Claude Code next starts. Because the block sets a collector endpoint, each person is asked to approve the managed settings in an interactive Claude Code session when they first arrive, and again when settings that need approval change.
- **Managed settings file.** Write the JSON above to `managed-settings.json` in the system directory on each machine with your endpoint management tooling: `C:\Program Files\ClaudeCode\managed-settings.json` on Windows, `/Library/Application Support/ClaudeCode/managed-settings.json` on macOS, and `/etc/claude-code/managed-settings.json` on Linux and WSL. Claude Code does not read the older Windows location under `C:\ProgramData\ClaudeCode`.
- **MDM or Group Policy.** Deliver the same keys as a macOS configuration profile in the `com.anthropic.claudecode` managed preferences domain, or on Windows as a `REG_SZ` value named `Settings`, holding the JSON, under `HKLM\SOFTWARE\Policies\ClaudeCode`.

## Claude Code inside the Claude desktop app

Code tab sessions that run on the person's computer read the same managed settings as the terminal client. Put `CLAUDE_CODE_ENABLE_TELEMETRY` and the `OTEL_*` variables in the `env` block of the managed settings file shown above. A local Code tab session applies the file deployed to the machine. Settings pushed from Claude's Organization settings also reach it when the person signs in with an eligible account. Code tab sessions in Anthropic's cloud receive only the Organization settings' managed settings, and SSH sessions read the managed settings file on the remote host. No separate per-machine step is needed for local Code tab sessions.

## Claude Cowork

Claude Cowork telemetry is configured once, for the whole organisation, in Claude's Organization settings, under **Data and Privacy → Monitoring**, on Claude for Teams and Claude for Enterprise, with no per-machine step. Fill in the three monitoring fields and save.

| Field | Value |
|---|---|
| **OTLP endpoint** | `https://otel.your-company.com` |
| **OTLP protocol** | `http/json` |
| **OTLP headers** | `Authorization=Bearer <your bearer token>` |

Claude Cowork loads these settings when a session starts, so sessions already open do not pick them up. The settings apply to Claude Cowork sessions that run on people's computers.

**Turn off Cowork in the cloud.** Claude Cowork sessions that run on Anthropic's cloud do not currently send their activity reliably, so Command Centre would miss them. In Organization settings, switch off both:

- **Cowork in the cloud** (beta), under **Claude Cowork**.
- **Chat and Cowork unified**, under **Capabilities**. It runs Cowork tasks in the cloud even when Cowork in the cloud is off.

On Anthropic's standard deployment of Claude desktop, Claude Cowork events carry prompt text and tool details unless the device setting `otlpContentCapture` says otherwise. Command Centre needs both, so if your device management sets that key, include `userPrompts` and `toolDetails` in it. If Claude Cowork prompts show as `<REDACTED>`, see [Troubleshooting and FAQ](troubleshooting.md#connecting-claude). Events that carry prompt text can also carry Claude's reply text. Command Centre keeps only the first 50 words of the reply to each prompt, its word count, whether it contains code and the model, and discards the rest. Claude Cowork events are told apart from Claude Code events by the service name each client reports, and both travel through the same collector.

**Check:** send a Claude Cowork prompt, then look for it in the **Audit Log** with the Product filter set to Claude Cowork. **Admin → Ingestion → Claude collector (OpenTelemetry)** shows the time of the last event from any Claude product.

## Claude in Office

Claude in Excel, Word, PowerPoint, Outlook and Google Sheets, Docs and Slides is configured once, for the whole organisation, in Claude's Organization settings, under **Office agents → Monitoring**. Fill in the same three fields as for Claude Cowork (**Copy settings from Cowork** fills them in) and save.

Claude in Google Sheets, Docs and Slides needs no setting of its own: the Claude add-on for Google Workspace reports through the same **Office agents → Monitoring** setting. Command Centre tells the two apart from the vendor each event carries and shows them as Claude in Office and Claude in Google. Google sends no document name, so Google work lists no file names.

| Field | Value |
|---|---|
| **OTLP endpoint** | `https://otel.your-company.com` |
| **OTLP protocol** | `http/json` |
| **OTLP headers** | `Authorization=Bearer <your bearer token>` |

Claude in Office/Google sends its activity from each person's browser, so the collector must accept requests from `https://pivot.claude.ai`. The bundled collector and the AWS and Azure collector configurations already do. A managed OTLP endpoint that does not answer the browser's cross-origin check will not work directly. The bearer token in the headers field reaches every user's browser.

Command Centre stores each prompt, the model and tokens of each model call, and the name and outcome of each tool call, beside Claude Cowork on Work Pulse, marked with the app it came from. It never stores the tool input or output, which hold document content, or the document's address: only the file name, on calls that changed the document. Claude in Office/Google sends no cost, so its spend is priced from the model rates on **Admin → Developer Pulse** and shown as an estimate, never added to any Cowork total. To hide the Office panels on an installation that does not use Claude in Office/Google, switch off **Show Claude in Office and Google** under **Admin → Work Pulse**.

**Check:** open a document, ask Claude something in the add-in, and within a few minutes the **Which products are people using?** panel on the Work Pulse overview shows the app.

## Claude Chat

Claude Chat sends no telemetry. On Claude for Enterprise, Command Centre reads every conversation from Anthropic's Compliance API.

1. In claude.ai, open [Organization settings → API](https://claude.ai/admin-settings/api-access). The Primary Owner turns the Compliance API on there.
2. Create a Compliance Access Key with the scopes `read:compliance_user_data` and `read:compliance_activities`. Scopes cannot be changed after a key is created, so include both now; the second is needed for the organisation activity feed, which is off by default. Command Centre never needs `delete:compliance_user_data`.
3. Copy the key straight away: Anthropic shows it only once.
4. In Command Centre, open **Admin → Access & Keys**, enter it in the **Compliance Access Key** field, use its test button, then select **Save settings**.

Command Centre checks for new Claude Chat prompts every two minutes, and its first check brings in the last 30 days. Command Centre stores people's prompts in full, the names of files they attach, the model and the connectors used, and how many artifacts and files Claude made, with their titles and file names. It never stores the text of Claude's replies.

## Why OpenTelemetry for Claude Cowork and Claude Code, and Anthropic's Compliance API for Claude Chat

Claude Cowork and Claude Code send their activity through OpenTelemetry to a collector you run. OpenTelemetry is the only route that carries what each session cost and which models it used, and the engineering measures: lines of code, commits, pull requests and edits accepted. OpenTelemetry has no Anthropic rate limit, and it works on Claude for Teams and Claude for Enterprise.

Claude Chat does not send OpenTelemetry, so Command Centre reads Claude Chat prompts through Anthropic's Compliance API, on Claude for Enterprise.

Anthropic's Compliance API can also return Claude Cowork and Claude Code sessions for Claude for Enterprise organisations. With a Compliance Access Key set, Command Centre reads them beside OpenTelemetry, to add replies' first 50 words and prompts telemetry did not send. Keep OpenTelemetry on as well: relying on the Compliance API alone loses:

- what each session cost, and the split by model;
- lines of code, commits, pull requests and edits accepted;
- Claude Code used through Amazon Bedrock, Google Cloud or a Console API key, which the Compliance API does not cover.

Spend per person per day could come from Anthropic's Analytics API instead, but its figures arrive about a day late, and costs can be revised for up to 30 days. The Compliance API also only allows 600 requests per minute, shared with every other tool the organisation connects to it.
