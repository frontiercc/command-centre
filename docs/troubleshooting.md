# Frontier Command Centre: Troubleshooting and FAQ

Fixes for the problems people most often hit when installing, signing in, connecting Claude, connecting ChatGPT and Codex, using department sync and Ask the data, running and updating Command Centre.

The commands are for Docker Compose installations: run them from the `command-centre` folder. If your problem is not listed, ask in [Discussions](https://github.com/frontiercc/command-centre/discussions), or report a bug in [Issues](https://github.com/frontiercc/command-centre/issues).

## Installing and signing in

**The site cannot be reached.** Command Centre is still starting. It is ready when `docker compose ps` shows the hub as `healthy`.

**The hub never becomes `healthy` after you made a new `.env`.** The database keeps the password from the first `.env`, and the settings Command Centre saved can only be read with the first `.env`'s encryption key. Put the first `.env` back, or start again with `docker compose down -v`, which deletes all data.

**Lost the setup token.** Run `docker compose restart hub`, then the command from [quick start step 4](../README.md#steps), and use the last token shown. A new token is printed only if the last one is over ten minutes old; if the log says a token was already issued, wait and restart again.

**Forgotten admin password.** Run `docker compose exec hub node scripts/reset-admin-password.mjs` and follow the prompts.

**Claude API key refused.** Create it inside a workspace in the [Claude Console](https://platform.claude.com/settings/keys). After the test, select **Save settings**: the test does not save it.

## Sample data

**Taken to the sign-in page, not setup.** The sample data was loaded before the admin account was created, and setup closes once the sample data is in. Start again with the commands in [Need to start again?](../README.md#need-to-start-again), create your admin account, then load the sample data.

**Pages still empty.** They fill in a few minutes after loading, once the scheduled jobs run. Reload to see new items in the sidebar.

**The Dashboard says the briefing needs a connection to Claude.** The briefing is written by Claude. Add your Claude API key, or your Amazon Bedrock region and key, under **Admin → Access & Keys**, test it, then select **Save settings**.

**Dev Framework Alignment scores missing.** Its demo scores are hidden by default. In `.env`, remove the `#` from `# CCC_DX_ALLOW_MOCK=1`, then run `docker compose up -d`. Do not do this on an installation with real data.

## Connecting Claude

**Nothing arrives.** Check the collector accepts your bearer token (address and token from **Admin → Ingestion**):

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X POST https://otel.your-company.com/v1/logs -H "Content-Type: application/json" -H "Authorization: Bearer <your bearer token>" -d '{}'
```

On Windows, use `curl.exe` and `-o NUL`. `200` means the token is right, `401` means it is wrong. If it is right, check that people's computers can reach the collector, that Claude Code was restarted and the settings approved, and that Claude Cowork sessions started after you saved the Claude Cowork monitoring settings.

**Some Claude Cowork sessions are missing.** Sessions run on Anthropic's cloud don't currently send their activity reliably. In Organization settings, switch off **Cowork in the cloud** (under Claude Cowork) and **Chat and Cowork unified** (under Capabilities).

**Claude in Office/Google activity doesn't arrive.** Check that **Office agents → Monitoring** in Claude's Organization settings has the collector's address, `http/json` and the bearer token. The add-in sends from the person's browser, so the collector must be reachable from their computer over HTTPS and must accept requests from `https://pivot.claude.ai`. The collector configurations supplied with Command Centre do. A reverse proxy or load balancer in front of it must pass the browser's cross-origin check (an `OPTIONS` request) through to the collector, rather than answer or block it. Then ask Claude something in Excel, Word or PowerPoint and check the **Which products are people using?** panel on the Work Pulse overview a few minutes later.

**Claude Cowork prompts show as `<REDACTED>`.** Set `otlpContentCapture` on the machine, then quit and reopen Claude Desktop.

Windows (PowerShell as administrator):

```powershell
New-Item -Path 'HKLM:\SOFTWARE\Policies' -Name 'Claude' -ErrorAction SilentlyContinue | Out-Null; Set-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Claude' -Name otlpContentCapture -Value '["userPrompts","toolDetails"]'
```

Mac:

```bash
sudo mkdir -p "/Library/Managed Preferences/$(whoami)" && sudo defaults write "/Library/Managed Preferences/$(whoami)/com.anthropic.claudefordesktop" otlpContentCapture -string '["userPrompts","toolDetails"]'
```

For many machines, deploy the same key with your device management tool.

**No grading yet.** Claude Cowork work is graded every five minutes, Claude Code sessions within an hour of going idle. Grading needs the Claude API key or Amazon Bedrock.

## Connecting ChatGPT and Codex

The setup is in [Connect ChatGPT and Codex](configure-command-centre.md#connect-chatgpt-and-codex). The test button on **Admin → Access & Keys → OpenAI (ChatGPT and Codex)** reports most problems.

**"Enter the ChatGPT workspace ID first".** The test needs the workspace ID as well as the key.

**"Invalid key".** OpenAI did not accept the key. Copy it again from OpenAI's admin console.

**"OpenAI did not find this workspace ID" or "this organisation ID".** Copy the ID again from OpenAI's admin console.

**"Key is valid but cannot read …".** The key lacks the read permission for each log the message names: ChatGPT conversations, Codex logs, Codex turns or costs. Give the key those permissions in OpenAI's console, or create a key that has them, then test again.

**The test passes but says spend is not checked.** No organisation ID is entered. Prompts and Codex spend will still arrive. ChatGPT spend needs the organisation ID.

**The test passed but nothing arrives.** Select **Save settings** after the test: the test does not save. Then check the status line in **Admin → Ingestion → Connect ChatGPT and Codex**. "Key set, awaiting the first sync" clears within a few minutes. "The last sync reported errors" means a log could not be read. The **System health** card on **Admin → System** shows the OpenAI sync job and its error.

**Only older activity has arrived.** The first sync reads the last 30 days oldest first, at most 300 files a run, so on a busy workspace the newest activity arrives last and can take some hours.

**Some people's prompts are missing.** A record with no single plain email address is skipped, and so is anyone on the exclusion list on **Admin → Ingestion**.

## Ask the data

**Ask the data is not in the sidebar.** It is for admins only, and appears once an admin turns it on under **Admin → Ask the data**. The **Ask the data** button in the top bar also needs the Claude API key or Amazon Bedrock.

**It says this month's spend cap has been reached.** Questions stop for the rest of the month once its spend reaches the cap. Raise **Monthly spend cap (USD)** on **Admin → Ask the data**, or wait for the next month.

## Settings

**Where are my settings?** In `.env` in the `command-centre` folder (a hidden file). Open it with `notepad .env` on Windows, `open -e .env` on a Mac, or `nano .env` on Linux.

**Change the bearer token.**

1. Make one: `docker run --rm node:22-alpine node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
2. Put it after `OTEL_ENDPOINT_SECRET=` in `.env`, then run `docker compose up -d`.
3. Straight away, copy the new settings from **Admin → Ingestion** into claude.ai, and update the OTLP headers in the Claude Cowork monitoring settings and in Office agents → Monitoring. Telemetry sent with the old token is refused and lost.

On AWS or Azure, change `OTEL_ENDPOINT_SECRET` in your secret store and redeploy the collector, then update Claude's settings as in step 3.

**Change the collector address.** On **Admin → Ingestion**, select **Edit** beside the collector address, enter the new one and save. Then copy the new Claude Code settings into claude.ai and update the OTLP endpoint in the Claude Cowork monitoring settings and in Office agents → Monitoring.

## Department sync

**The Department sync section says it works with Microsoft Entra ID only, but you use Entra.** Check that the single sign-on **Issuer URL** is `https://login.microsoftonline.com/<tenant ID>/v2.0`, save the single sign-on settings, and reload the page.

**After switching it on, Microsoft asks for permission or admin approval at sign-in.** Grant admin consent for **User.Read** on the app registration, as in step 1 of [Department sync](configure-command-centre.md#department-sync).

**The Daily lookup says it can't read the directory.** Add **User.Read.All** as an application permission, with admin consent. Until then, departments update only when people sign in.

**Someone's department doesn't update.** Look for them under **Kept manual** (their department was set by hand; select **Return to directory**) or under **Not found** (no address in Entra matches their email). Otherwise, their department is empty in Entra, which never removes one.

**A new department appeared that should be an existing one.** Add the directory's name to the **Name map** and select **Save name map**. The next lookup moves those people.

## Running it

**Stop and start.** `docker compose stop` keeps your data; `docker compose up -d` starts again.

**Remove it.** See [Uninstall](uninstall.md).

## Updating

### Back up first

Back up the database, and keep a copy of `.env` with it: stored secrets, such as API keys, cannot be read without its `CCC_ENCRYPTION_KEY`.

```bash
docker compose exec -T postgres pg_dump -U ccc -d ccc > command-centre-backup.sql
```

On Windows, run the backup and restore commands in Command Prompt, not PowerShell.

### Upgrading from 1.9.0 to 1.10.0

- **Update as usual.** Migration 0076 runs when the Hub starts.
- **Developer Pulse's new spec panel fills in from the prompts and skills already stored**, within a few minutes. Most feature names appear from the update onwards, and for Claude Code need `OTEL_LOG_TOOL_DETAILS=1`.

### Upgrading from 1.8.14 to 1.9.0

- **Back up first.** The first start adds two tables and two columns to the database (migration 0075). Updates go forward only, so going back means restoring the backup.
- **Managers can now open Admin → Developer Pulse**, as they can Admin → Work Pulse: the figures and Generate briefing, not the settings. Untick it for Manager on **Admin → Roles** if you don't want this.
- **Everyone else keeps the access they have** until an administrator changes a role.
- **Everyone who has the Pulse role now follows their department**, along with people added automatically. That changes nothing until you give a department a role.
- **The weekly digest preview is for administrators only**, like the page it is on.

### Upgrading from 1.8.11 to 1.8.12

- **Rebuild the Hub and the collector** to pick up the latest security fixes. `docker compose up -d --build` now fetches the newest Node.js each time; on AWS or Azure, build with `--pull`.
- **Check the Hub's Node.js** with `docker compose exec hub node -v`. It should be 22.23.4 or later.
- **Activity waiting in the collector is kept** through the update.
- **The collector logs a warning that its batch processor is deprecated.** It still works, and there is nothing to do.

### Upgrading from 1.8.0 to 1.8.11

- **Back up first.** The first start adds three tables and a column to the database (migrations 0072 to 0074). Your data is not rewritten, but updates go forward only, so going back means restoring the backup.
- **Some past months may leave FinOps and Spend Review.** They now offer only months whose data is still complete. Closed months stay in FinOps.
- **A grading backlog clears faster.** If you have one, Claude API spend may rise until it is clear.
- **Tokens and cached tokens are shown separately.** Token totals on FinOps and in the Audit Log look smaller than before; spend is worked out as before.

### Upgrading from 1.6.0 to 1.8.0

There is no 1.7.0.

- **Back up first.** On its first start, 1.8.0 adds three tables and a few columns to the database (migrations 0067 to 0071). Your data is not rewritten, but updates go forward only, so going back means restoring the backup.
- **A new AI check is on.** Once an hour, Claude reads finished sessions to say whether each answer worked first time. It sends prompts and the first 50 words of replies, masked, with your Claude API key. Turn it off under **Admin → Work Pulse → Did the AI's answers work first time?**
- **Agent actions is off.** Turn it on under **Admin → Ingestion** if you want it.
- **Prompts from the Compliance API may rise.** 1.6.0 kept only the first of a prompt typed twice, and could lose prompts when someone had two sessions open at once. Sessions it has already read are corrected only if they get new activity.
- **Connector counts will rise.** Calls to the same connector tool in the same second used to count as one. New calls are counted in full.
- **Claude Code prompt counts may drop a little.** When a helper agent or background command finished, Claude Code's own note about it was counted as a person's prompt. New ones are left out; those already stored stay.

### Upgrading from 1.5.1 to 1.6.0

- **Back up first.** On its first start, 1.6.0 adds one table and a few columns to the database (migration 0066).
- **With a Compliance Access Key set, it starts reading Claude Cowork and Claude Code sessions** from the Compliance API, and keeps the first 50 words of each reply. Claude Code's telemetry can send reply text too; set `OTEL_LOG_ASSISTANT_RESPONSES` to `0` to stop it.

### Upgrading from 1.4.1 to 1.4.2

- **Back up first.** On its first start, 1.4.2 adds two indexes and one small table to the database (migrations 0056 and 0057). Nothing existing is rewritten, but updates go forward only, so going back means restoring the backup.
- **The first start takes a little longer on a big hub** while the two indexes are built. On a test hub with five million stored prompts it took about 12 seconds.
- **So What leaves out waves it can't measure.** Before 1.4.2, retention deleted the first dates the waves are measured from once they were older than its window (90 days unless changed). Those can't be brought back, so a wave that started before then is left out rather than shown wrong. Waves from then on are kept and show as before.

### Upgrading from 1.4.0 to 1.4.1

- **Nothing to do.** 1.4.1 adds no tables or columns, so you can go back to 1.4.0 without restoring a backup.
- **One setting is gone.** The model for the FinOps AI summary did nothing, because the summary is written in code, so it has been removed. Any value you set is ignored.

### Upgrading from 1.3.0 to 1.4.0

- **Back up first.** On its first start, 1.4.0 adds six tables and columns to the database (migrations 0050 to 0055: Team Coaching actions, So What decisions, the names of files ChatGPT and Claude Chat replies list, and the Ask the data question log). Nothing existing is rewritten, but updates go forward only, so going back means restoring the backup.
- **FinOps stays for administrators and managers.** Anyone else who opens its address directly is now told so and sees no figures. Each person reaches their own Spend Review from My Pulse or My Developer Pulse while FinOps is on.
- **A person's spend is shown only to them, administrators and managers.** Colleagues and viewers who could see each department member's Claude Code and Codex spend on Developer Pulse now see "hidden".
- **Two time-saved settings are gone.** Minutes saved per Claude Cowork session and per Claude Chat conversation have been removed; Developer Pulse's Value counts time saved from pull requests and commits only. Any values you set are ignored.
- **Ask the data is off.** It is new in 1.4.0, in preview and for administrators only; turn it on under **Admin → Ask the data** if you want it.
- **Skills discovery no longer runs.** Its weekly web search had nowhere to show its results once the Work Pulse skills page became the S&C Board, so it is switched off and makes no further model calls.

### Upgrading from 1.2.0 to 1.3.0

- **Back up first.** On its first start, 1.3.0 moves Claude Chat prompts into the Cowork table and deletes the old table, so a 1.2.0 Hub cannot run against the upgraded database; going back means restoring the backup.
- **The first start can take longer** on a hub with a long Claude Chat history. On AWS or Azure, give that start a longer health-check grace period.
- **Stored Claude Chat prompts are graded after the upgrade**, and the first 30 days of ChatGPT prompts once ChatGPT is connected, using your Claude API key. New Claude Cowork prompts wait behind them until the queue clears. **Classify ChatGPT prompts** under **Admin → Work Pulse** leaves ChatGPT prompts ungraded.

### Update

Each release is tagged, for example `v1.0.1`, and the [releases page](https://github.com/frontiercc/command-centre/releases) says what changed. Replace `v1.0.1` with the release you want:

```bash
git fetch --tags
git checkout v1.0.1
docker compose pull postgres
docker compose up -d --build
```

Command Centre updates its database when it starts and keeps your data. Updates go forward only: to go back, restore the backup you took first.

### Restore a backup

Into an empty installation, with the `.env` you kept:

```bash
docker compose down -v
docker compose up -d postgres
docker compose exec -T postgres sh -c "until pg_isready -h 127.0.0.1 -U ccc -d ccc; do sleep 2; done; psql -U ccc -d ccc" < command-centre-backup.sql
docker compose up -d --build
```

On AWS or Azure, restore from your managed database's backups instead, keeping the same `CCC_ENCRYPTION_KEY`.
