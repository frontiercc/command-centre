# Frontier Command Centre: Configure Command Centre

Once you have signed in as the first administrator, this page walks through each area of Command Centre's settings, in the order to set them up. It applies to every installation, on your own server or in the cloud.

All configuration lives under **Admin** in the navigation; only administrators see all of it. Settings are stored in the database and take effect without a restart. Secret values (API keys, webhooks, the SSO client secret, the SMTP password, the GitHub token) are encrypted at rest with `CCC_ENCRYPTION_KEY`, are shown masked after saving, and are only ever cleared with their **Remove** button; saving a blank field leaves the stored secret in place.

Several major features are off until you enable them.

| Area | Where | State on a new instance |
|---|---|---|
| Claude API key, Compliance Access Key, Analytics API key, SSO, department sync, SMTP, user accounts | Admin → Access & Keys | Empty |
| ChatGPT and Codex: OpenAI Admin API key, workspace ID, organisation ID | Admin → Access & Keys → OpenAI (ChatGPT and Codex) | Empty |
| Core AI model, FinOps, seats, Weekly Digest, Weekly Highlights, Metrics Connector, system health | Admin → System | FinOps, digest and highlights off |
| Departments (bulk), monitoring exclusions, Claude collector status, identity conflicts | Admin → Ingestion | Empty |
| Work Pulse settings and tiers | Admin → Work Pulse | On |
| Developer Pulse settings, GitHub overlay, prices, tiers | Admin → Developer Pulse | On |
| Use Cases | Admin → Use Cases | Off |
| Ask the data (preview) | Admin → Ask the data | Off |
| Cost centres | Admin → Cost Centres | Available once FinOps is on |
| Retention | Admin → Data | Defaults applied |
| Alerts, thresholds, Slack and Teams alerts | Admin → Risk Scoring | Slack and Teams alerts off; Claude Code daily spend limit $100; Codex daily spend limit $500 |

**Contents:** [Claude API key and models](#claude-api-key-and-models) · [Claude through Amazon Bedrock](#claude-through-amazon-bedrock) · [Claude Chat, Cowork and Claude Code through Anthropic's Compliance API](#claude-chat-cowork-and-claude-code-through-anthropics-compliance-api) · [Anthropic's reported cost, seats and spend limits](#anthropics-reported-cost-seats-and-spend-limits) · [Connect ChatGPT and Codex](#connect-chatgpt-and-codex) · [Single sign-on](#single-sign-on) · [Department sync](#department-sync) · [Email (SMTP)](#email-smtp) · [Users, roles and departments](#users-roles-and-departments) · [Cost centres, licensed seats and seat price](#cost-centres-licensed-seats-and-seat-price) · [Retention](#retention) · [Agent actions](#agent-actions) · [Content and AI switches](#content-and-ai-switches) · [Work Pulse](#work-pulse) · [Developer Pulse and the GitHub overlay](#developer-pulse-and-the-github-overlay) · [Use Cases](#use-cases) · [Skills and Connectors Board](#skills-and-connectors-board) · [Ask the data (preview)](#ask-the-data-preview) · [Weekly Digest](#weekly-digest) · [Weekly Highlights](#weekly-highlights) · [High-priority alerts to Slack and Microsoft Teams](#high-priority-alerts-to-slack-and-microsoft-teams) · [System health and telemetry-silence alerts](#system-health-and-telemetry-silence-alerts) · [Metrics Connector](#metrics-connector) · [Reports](#reports)

## Claude API key and models

Every AI-judged feature depends on this key, so set it first.

1. Go to **Admin → Access & Keys → AI features**, paste the key into **Claude API Key**, select **Test**, and then **Save settings**, below the Endpoint security panel.
2. Go to **Admin → System → Core AI model**, choose the **Model** and select **Save**. The default is Haiku. This model runs the dashboard briefing, anomaly detection, Reports, intent assessment, the PII confirmation check, session descriptions, the check on whether the AI's answers worked first time, and Work Pulse human time estimates, and personal weekly briefings follow it unless you set otherwise.

Most features with their own model offer a drop-down filled from your key's model list, so those lists only fill once the key works. The defaults are sensible starting points and you can leave them: Work Pulse classifier Haiku, Developer Pulse classifier Haiku, organisation briefings Sonnet, use case session judging Sonnet, department processes Sonnet, skill drafting Sonnet. Ask the data has no model setting: it always runs on Claude Haiku 5.5.

**Check:** the **Test** button reports success, and the model drop-downs on Admin → Work Pulse list models.

## Claude through Amazon Bedrock

Command Centre can reach Claude through Amazon Bedrock in your own AWS account instead of with an Anthropic API key.

Before you start, in AWS:

1. In the Amazon Bedrock console, switch on the Claude models you want, in the region you will use.
2. Create a Bedrock API key in that region. A short-term key expires after 12 hours, so for everyday running use a long-term key.

In Command Centre, go to **Admin → Access & Keys → AI features**, set **Connect to Claude through** to **Amazon Bedrock**, enter the **AWS region** and the **Bedrock API key**, select **Test**, and then **Save settings**. Every AI feature then uses Bedrock, and the model drop-downs list the Claude models Bedrock serves. The Hub signs in to Bedrock only with the key saved there, never with any other AWS sign-in on its machine. The environment variables `AI_PROVIDER=bedrock` and `BEDROCK_REGION` set the choice and region; a value saved on the page wins, and the key is always entered on the page. With Docker Compose, add these variables to the hub's `environment` in `docker-compose.yml`: a value in `.env` alone does not reach the Hub.

**Check:** the **Test** button reports which region and model answered.

## Claude Chat, Cowork and Claude Code through Anthropic's Compliance API

Command Centre captures Claude Chat by pulling it from the Anthropic Compliance API, which requires Claude for Enterprise. Command Centre stores each person's prompts in full, subject to personal-data and intent flagging, with the names of any files they attach, and Work Pulse sorts them into tiers alongside Claude Cowork work. For Claude's replies it stores metadata only: the model, and the number of artifacts and files Claude made with their titles and file names (personal data masked), never the reply text. Command Centre also records which named connectors a chat used.

1. In claude.ai, open [Organization settings → API](https://claude.ai/admin-settings/api-access). The Primary Owner turns the Compliance API on there; a Primary Owner or Owner then creates a Compliance Access Key with the scopes `read:compliance_activities` and `read:compliance_user_data`.
2. In **Admin → Access & Keys → Claude Enterprise APIs**, paste it into **Compliance Access Key**, select **Test**, then **Save settings** below the Endpoint security panel.

The same key also reads Claude Cowork and Claude Code sessions, with nothing more to set up. A session is read once it has been quiet for five minutes. What it adds depends on whether telemetry already sent the session:

- **Telemetry sent it:** the first 50 words of each reply, and the words of any prompt that arrived redacted, including where you chose not to send prompts or replies in telemetry. Claude Cowork does not say which telemetry session a transcript belongs to, so a prompt that cannot be matched with certainty is kept, and can occasionally be counted twice.
- **Telemetry never sent it:** the prompts, the first 50 words of each reply, and the names of the tools Claude used. The Compliance API carries no tokens or cost, so keep telemetry connected for spend.

The sync runs every two minutes, up to 200 changed chats per run. The first run reaches back 30 days, or less if your Chat retention period is shorter.

**Check:** a **Last sync** line appears under the key within a few minutes, showing chats, prompts, connectors and activities (0 unless the Activity Feed, off by default, is on), then, when the run read any, Cowork and Claude Code sessions with the prompts added, prompts filled in and replies. An error count is added only when a run has errors. The figures count what the run examined, so no error count means it is working. Claude Chat prompts then appear in the Audit Log with Anthropic Compliance API as their source.

## Anthropic's reported cost, seats and spend limits

Optional, on Claude for Enterprise. An Analytics API key brings in Anthropic's own cost figures for FinOps to check against, the number of seats, each person's daily activity and their spend limits.

1. The Primary Owner creates the key at claude.ai/analytics/api-keys with the `read:analytics` scope. Add `read:spend_limits` to show people's spend limits in Spend Review.
2. Paste it into **Admin → Access & Keys → Claude Enterprise APIs → Analytics API Key**, select **Test**, then **Save settings**.

**Check:** the test succeeds, and the daily figures arrive within a day.

## Connect ChatGPT and Codex

> **Preview.** ChatGPT and Codex support is in preview. We are looking for organisations on ChatGPT Enterprise or Edu to test it; to take part, say hello in [Discussions](https://github.com/frontiercc/command-centre/discussions).

Command Centre reads ChatGPT and Codex activity from OpenAI's Compliance API, which needs ChatGPT Enterprise or Edu. ChatGPT Chat and ChatGPT Work prompts are measured and graded in Work Pulse beside Claude's everyday work, Codex prompts in Developer Pulse beside Claude Code, and their spend appears in FinOps and Spend Review. Command Centre only reads from OpenAI. It stores people's prompts, the names of files they attach in ChatGPT, and the first 50 words of each ChatGPT and Codex reply; never the rest of a reply. [The OpenAI Compliance API pull](ai-data-flow.md#the-openai-compliance-api-pull) lists everything it stores.

Command Centre's own AI features run on Claude, so add your Claude API key first, even if ChatGPT and Codex are your only products.

1. **Create an OpenAI Admin API key.** A ChatGPT workspace owner creates it in OpenAI's admin console. The hint on the Access & Keys page names **Credentials → Admin keys** at admin.openai.com. OpenAI controls that menu, so check where it is in your own console.
2. **Give the key read access to four logs:** conversation messages, Codex logs, Codex turns and costs. Use the matching read permissions as OpenAI's console names them. Command Centre makes only read requests.
3. **Find your two IDs** in OpenAI's admin console: the ChatGPT workspace ID and the OpenAI organisation ID. ChatGPT spend needs the organisation ID. Without it, Command Centre skips OpenAI's cost records and shows no ChatGPT spend. Codex spend comes from Codex's own turn records and needs only the workspace ID.
4. **Enter them in Command Centre.** In **Admin → Access & Keys → OpenAI (ChatGPT and Codex)**, paste the key into **OpenAI Admin API Key**, then fill in **ChatGPT workspace ID** and **OpenAI organisation ID**.
5. **Select Test.** It checks that the key can read conversations, Codex logs and Codex turns, and costs once an organisation ID is entered. A failure names each log the key cannot read.
6. **Select Save settings**, below the Endpoint security panel. The test does not save.

Command Centre checks for new files about every five minutes. Its first sync reaches back 30 days, or less if your Cowork or Code retention period is shorter. It reads the oldest files first, at most 300 files a run, so on a busy workspace the first sync spreads over several runs and can take hours. The newest activity arrives last. How often OpenAI publishes new files, and how long it keeps them, is up to OpenAI: check its documentation.

People are matched to Command Centre accounts by email, as for Claude. A record with no single plain email address is skipped, and so are people on the exclusion list (see [Users, roles and departments](#users-roles-and-departments)).

Command Centre's AI features send ChatGPT and Codex prompts to Anthropic, as they do Claude's. [ChatGPT and Codex prompts in AI features](ai-data-flow.md#chatgpt-and-codex-prompts-in-ai-features) lists which features do, and how to stop each.

Two switches on the same panel change what happens without removing the key. Select **Save settings** after changing either.

- **Pause sync** stops collecting ChatGPT and Codex activity. The key stays saved and everything already collected stays on screen. Switching it back on carries on from where the sync stopped, so nothing is missed, as long as OpenAI still holds the files (it keeps them for a limited time: check its documentation). While paused, the panel says so above the last sync time.
- **Show ChatGPT and Codex** decides whether ChatGPT and Codex appear on the dashboard, Work Pulse, Developer Pulse, FinOps, Spend Review, the S&C Board, use cases, reports and briefings. Switched off, those screens show Claude only, and their All figures cover Claude alone. Collection carries on, so switching it back on shows everything with no gap. The Audit Log always lists ChatGPT and Codex prompts, because it is the compliance record. A FinOps period closed while they were shown keeps its figures.

To disconnect, select **Remove** beside the key. This also resets the sync position, so a key added later starts again from up to 30 days back. Prompts already stored stay until retention removes them. If the key was set in the `OPENAI_ADMIN_API_KEY` environment variable, Remove does not clear it: delete the variable where you set it and recreate the Hub. With Docker Compose, that is the hub's `environment` in `docker-compose.yml`; then run `docker compose up -d`, because a plain restart keeps the old value.

**Check:** **Test** reports success. Within a few minutes a **Last sync** line appears under the fields, showing the files read and the ChatGPT Chat, ChatGPT Work and Codex prompts found, with an error count when a run had errors. The status line in **Admin → Ingestion → Connect ChatGPT and Codex** reads "Syncing, ChatGPT and Codex records arriving". ChatGPT and Codex prompts then appear in the Audit Log, each marked with its product and with OpenAI Compliance API as its source.

## Single sign-on

Single sign-on lets people sign in through your identity provider while Command Centre keeps its own roles. A person can only sign in this way if an account already exists for their email and has SSO switched on; an unknown email is refused, never created.

1. In your identity provider, register a web application (a confidential client with a secret). Set its redirect URI to `https://<your-hub-hostname>/api/auth/sso/callback`. Make sure the ID token includes `email` and `email_verified` set to true. On Microsoft Entra ID, add `email` and `xms_edov` as optional ID token claims under **Token configuration**.
2. In **Admin → Access & Keys → Single sign-on (OIDC)**, enter the **Issuer URL** (Command Centre reads the provider's discovery document from it), the **Client ID**, the **Client secret**, a **Provider label** for the sign-in button, and the **Redirect base URL** `https://<your-hub-hostname>`. The page shows the exact **Callback URI** to register; compare it with what you entered in the provider.
3. Switch on **Enable SSO**, select **Save SSO settings**, then **Test connection**.
4. Switch on SSO for each person who should use it, in the SSO column of the Users table on the same page. To do it in bulk, tick the people and select **Enable SSO for selected**.

People who appear automatically because their telemetry arrived have SSO off until you switch it on.

**Check:** **Test connection** reports success. Sign out, use the SSO button on the sign-in page, complete your provider's prompt and land on the dashboard. A refused attempt returns to the sign-in page with a reason, and every attempt is written to the audit trail.

## Department sync

Department sync keeps each person's department in step with Microsoft Entra ID, so departmental reporting follows your organisation's structure without anyone typing departments in. It reads a person's department when they sign in with Microsoft, and once a day looks up everyone Command Centre knows by email, including people who never sign in. It writes departments only, never single sign-on access or accounts. For anyone who is not an admin, such as a manager, the department also sets which department's data they can see, and anyone who follows their department gets the role you gave it on **Admin → Roles**, so when the sync moves them, what they can see and their role move with them. Admins see every department whatever their department says. It needs single sign-on with Microsoft Entra ID; other identity providers, including Google Workspace, are not supported yet.

1. **Grant two read-only permissions.** In Microsoft Entra ID, open the app registration you use for single sign-on, then **API permissions → Add a permission → Microsoft Graph**, and add:
   - **Delegated permissions → User.Read**, which reads the department of the person signing in;
   - **Application permissions → User → User.Read.All**, which the daily lookup of everyone needs.

   Then select **Grant admin consent for (your organisation)**. This needs a Global Administrator or Privileged Role Administrator. Without User.Read.All, departments update only when people sign in, and the admin page says so.
2. **Fill in departments in Entra**, under **Users → (person) → Edit properties → Job information → Department**, if your HR system does not already.
3. **Switch it on.** In **Admin → Access & Keys → Department sync · Microsoft Entra ID**, switch on **Automatically synchronise departments from SSO**. Nothing changes yet.
4. **Preview.** Select **Preview**. It lists each department name found in Entra, the Command Centre department it lands on, whether that is an existing department, one from your name map or a new one, and how many people it covers. If anyone would change role, it says how many, and from what to what.
5. **Map names that differ.** Where Entra uses a different name for a department you already have, for example "Eng" for "Engineering", add a row under **Name map** and select **Save name map**; the preview refreshes. Differences in capitals and spacing never need mapping.
6. **Apply.** Select **Apply**. Departments are written now, and from then on update at sign-in and in the daily lookup. If you switch department sync off and later on again, nothing changes until you preview and apply again.

How the rules work:

- A department set by hand, on a person's page or with **Set dept** or **+ Add user** on Access & Keys, is never changed by the sync, and nor is one already on record when the Hub updated to 1.10.5, unless the directory had set it. It is listed under **Kept manual** until you select **Return to directory**.
- An empty department in Entra never removes one.
- People are matched on every address Entra holds for them: email, sign-in name, other emails and proxy addresses.
- A name that matches no existing department becomes a new department, and is listed under **Names waiting to be mapped** until you map it.
- People Entra does not have, such as contractors using another address, keep their department and are listed under **Not found**.
- If Entra cannot be reached, nothing changes and sign-in carries on as normal. A failed daily lookup appears in System health.

Every change is recorded, with its date and whether the directory or an administrator made it, under **Department source** on the person's page. In FinOps, when the directory moves someone from one department to another during a month that has not been closed, their spend before the move counts to the old department and their spend after it to the new one. A person's first department from the directory applies to the whole month, because it usually fills in a blank or corrects a guess, and a department set by hand applies to the whole open month. Closed FinOps months and Work Pulse's past weeks never change; figures for the last 7 or 30 days use each person's current department.

**Check:** after **Apply**, the **Daily lookup** line shows how many departments were updated, and a person's page shows **From the directory** under **Department source**. Change someone's department in Entra and have them sign in with Microsoft: their department updates within a few seconds.

## Email (SMTP)

Email carries password reset links and the Weekly Digest.

1. In **Admin → Access & Keys → Email (SMTP)**, enter **SMTP host**, **Port** (587 by default), **SMTP username**, **SMTP password**, **From address** and **From name**, and select **Save SMTP settings**.
2. Set the Hub's public address in **Admin → System → Weekly digest → Hub URL** as `https://<your-hub-hostname>`, and save. Password reset links are built only from this address or the SSO redirect base URL, never from the address a browser happens to send, so with neither set no reset email is sent.

**Check:** on the sign-in page, request a password reset for your own account and confirm the email arrives with a link to your hostname.

## Users, roles and departments

People appear in Command Centre automatically the first time their telemetry, Claude Chat activity or ChatGPT and Codex activity arrives, matched by email, with the contributor role "Pulse (Work and Developer)" and no password. Your job is to assign departments and to give the right people wider roles.

| Role | What it can see |
|---|---|
| Admin | Everything, including the Admin area and every person's prompts in the Audit Log |
| Manager | Dashboard, Alerts, Reports, organisation overviews, FinOps, Spend Review, Use Cases, the Work Pulse and Developer Pulse admin pages, the Board; the Audit Log, So What and Team Coaching for their own department |
| Viewer | Dashboard, Alerts, Reports, the Work Pulse and Developer Pulse overviews and department pages, Developer Pulse Value, Use Case Governance, the Board and their own Spend Review; never the Audit Log, FinOps, the Users pages, So What, Team Coaching or Ask the data |
| Pulse (Work and Developer) | Their own and their department's Work Pulse and Developer Pulse pages, the Board and their own Spend Review |
| Work Pulse | As above, Work Pulse only (Claude Chat, Claude Cowork, Claude in Office/Google and ChatGPT) |
| Developer Pulse | As above, Developer Pulse only (Claude Code and Codex) |

1. **Load departments in bulk.** In **Admin → Ingestion → Pre-populate users**, paste the CSV of `email,display_name,department` and select **Import users**. Rows whose email already exists are skipped, so import before you connect clients. Nobody imported counts as seen until their first activity arrives. People are matched by email whether they first appear in Claude's telemetry or in OpenAI's Compliance API (ChatGPT and Codex). Each imported person gets a sign-in account they cannot use until you set it up or they reset their password. They have the role of their department, if it has one, or Work Pulse; change it to Pulse (Work and Developer) for anyone who also uses Claude Code or Codex. Imported departments count as confirmed.
2. **Exclude people from monitoring.** In **Admin → Ingestion → Exclude people from monitoring**, list their emails, one per line, and select **Save exclusion list**. Claude telemetry, conversations and sessions from Anthropic's Compliance API, daily activity from Anthropic's Analytics API, and ChatGPT and Codex records from OpenAI's Compliance API for these addresses are dropped on arrival: nothing is written, including spend, and no alert fires. GitHub commits by them are not counted as theirs or listed as unmatched, and count as no AI tool recorded; a commit that shows only a GitHub login is recognised when another recent commit pairs that login with a listed address. The Compliance API's Activity Feed (logins and admin actions) is an audit trail: it is off by default and, when it is on, is kept for everyone. Data already collected stays until you delete it on the person's page in **Admin → User Insights**.
3. **Set roles and departments.** In **Admin → Access & Keys → Users**, use the role selector and **Set dept** on each row, and give every manager a department. A department set here or on the person's User Insights page is saved to both their sign-in account and their activity record, and the page says what it opens for them and when their role would change with it. If the two differ, the person's page says so, with a button to use either department for both. Saving only a name never changes a department. A name that differs from an existing department only by capitals or spaces takes the existing spelling. Create accounts for administrators, managers and viewers who do not use Claude or ChatGPT with **+ Add user**, which opens the **New user** form.

If your Claude Code settings send a `department` attribute with telemetry, Command Centre uses it for a person it has not seen before; an existing department is never overwritten. Because the value comes from the person's own computer, it counts in the figures but gives them no access: the Users table on **Admin → Access & Keys** marks it **Not confirmed**, and they see only their own pages until you select **Confirm** or department sync sets it. To confirm several at once, tick their rows and select **Confirm departments**. With single sign-on through Microsoft Entra ID, [Department sync](#department-sync) can keep departments up to date from the directory instead. A department you set by hand stays as you set it, and every department already on record when you update to 1.10.5 counts as set by hand, unless it came from the directory.

**Check:** the Users table on **Admin → Access & Keys** shows imported people with their departments.

### Changing roles and adding your own

In **Admin → Roles** you choose which pages each role can open, with a tick for each page and one for **See prompt text**. The table above is how the roles start.

- **Change a role:** select **Edit**, tick or untick pages, then **Save**. Admin always has every page. Everyone with the role is affected within a minute.
- **Add a role:** give it a name and choose the role it **Starts from**. It behaves like that role on the pages they share, with the same people's data and the same actions. A page you add beyond them works as it does for a Manager: whole-organisation figures and a Manager's actions on that page, everyone's spend on FinOps and Spend Review included. The editor says so beside each page you add. My Pulse and My Developer Pulse only ever show the person their own work; seeing a colleague's needs **Users**. Pages a Manager sees for one department only stay limited to the person's own department.
- **Let a role read prompts:** for a role that starts from anything but Manager, **See prompt text** does nothing on its own. Tick a page that shows prompts as well, such as **Audit Log**, and give each person a confirmed department; they then read that department's prompts.
- **Hide what people typed:** untick **See prompt text**. The Audit Log still lists every row, but prompts, replies and commands are left out there, in Alerts and on every other page, and its search matches message IDs only. AI summaries, such as the one-sentence account of what someone worked on, still show.
- **Give a department a role:** everyone who follows their department gets it, once their department is confirmed. You are asked first, with the number of people whose role will change. People Command Centre adds itself follow their department. Choosing a role for someone on **Admin → Access & Keys** replaces that, until you choose **Follow department** again. A department cannot be given Admin.
- **Delete a role:** its people go back to the role it started from. Departments that had it have no role, so people following them go back to their own starting role.

Of the Admin pages, only **Work Pulse** and **Developer Pulse** can be given to another role. Both work as they do for a Manager, who sees the figures and can generate briefings. Their settings stay with administrators. The rest of the Admin area and Ask the data stay with administrators.

## Cost centres, licensed seats and seat price

FinOps rolls up each person's measured AI spend on Claude Code, Claude Cowork, ChatGPT and Codex by cost centre for a calendar month. Claude in Office/Google spend is shown separately as an estimate, since Office sends no cost. Spend Review shows, person by person, where the money goes and whether a cheaper route exists. FinOps is visible to administrators, managers and any role given it on **Admin → Roles**, because individual cost is close to salary information; Spend Review shows administrators and managers everyone's review and each person their own. Spend figures are measured from telemetry: Claude Code spend is priced from the model rates in Developer Pulse, and Claude Cowork spend is the cost each Claude Cowork request reports. ChatGPT and Codex spend is priced from OpenAI's token counts with the same rate table, which includes OpenAI's published rates. A ChatGPT cost record that carries only token totals is valued at the dollar figure OpenAI reports in it. Claude Chat cost is not part of the chargeback total.

1. In **Admin → System → FinOps**, switch on **Enable FinOps (cost and chargeback)**. Switch on **Model efficiency (FinOps)** as well if you want the spend-by-activity and model view. Enter **Claude seat price (USD/month)** and, for ChatGPT Enterprise, **ChatGPT seats** and **ChatGPT seat price (USD/month)**. OpenAI charges per seat assigned at the start of each month, apart from usage, and FinOps shows that licence cost beside ChatGPT usage, never added to it. Save.
2. In **Admin → System → General**, enter **Claude licensed seats** and save. FinOps uses seats and price to estimate the cost of unused seats; the estimate never enters the chargeback total. With an Analytics API key set you can leave it blank: FinOps then uses the seat count Anthropic reports.
3. In **Admin → Cost Centres**, create each cost centre with its optional **GL code** (both can be edited later), then use **Department mapping** to assign each department. A department with no mapping is its own cost centre; people with no department fall into Unallocated. A change to the mapping also moves the spend of every past month that is not closed.
4. Check the model prices in **Admin → Developer Pulse → Rates** against your agreement with Anthropic and, for ChatGPT and Codex, with OpenAI. Add any provider-specific model identifiers you use. A price you set stays as it is when a later version corrects the built-in one; every other model follows the built-in price, and **Use built-in price** puts one back. Changing a price reprices every month that is not closed in FinOps. A model with no price is shown as unpriced, and a price of zero throughout cannot be saved.

Once a month has ended (UTC) an administrator can close it on the FinOps page, which freezes an immutable snapshot for billing; a closed period cannot be reopened.

**Check:** FinOps appears in the navigation for administrators and managers, and the department mapping lists your departments.

## Retention

Retention decides how long people's prompt text and related records are kept. Set it to your data protection officer's decisions before telemetry arrives.

In **Admin → Data → Data retention**, set each period (minimum 7 days) and the **Retention mode**, then select **Save retention settings**.

| Setting | Default (days) |
|---|---|
| Cowork content retention | 90 |
| Code retention | 90 |
| OTel events retention | 30 |
| Adoption analytics retention | 365 |
| Compliance events retention | 365 |
| Chat retention | 90 |
| Error events retention | 90 |
| Alerts retention (resolved and dismissed only) | 90 |

**Cowork content retention** covers everyday work in Claude Cowork, Claude in Office/Google, ChatGPT Chat and ChatGPT Work, including ChatGPT's reply times and spend, and **Code retention** covers Claude Code and Codex, including Codex's turns, actions and spend. Agent actions, where they are recorded, follow the product they came from and are deleted in both modes. On a hub with only OpenAI connected these two read **ChatGPT retention** and **Codex retention**, and the settings for Claude-only stores (OTel events, adoption analytics, compliance events and Claude Chat) are hidden.

**Strip content (keep metadata)**, the default, replaces prompt text past its period with a fixed marker and keeps each prompt's row. **Full purge (delete rows)** deletes them. Both modes delete Claude Code, ChatGPT and Codex usage and spend records past their period, along with other metadata-only records, such as those kept for Claude Chat replies, and the names of files attached in a session once the session is past its period. With archiving on, the records the cleanup is about to delete or strip are first copied to your bucket. Attached file names, the prompt's words and the AI's explanation on an alert that is kept, and the Hub's own bookkeeping are not copied; [Archive before purge](security-and-data-protection.md#archive-before-purge) lists what an archive holds and leaves out.

FinOps and Spend Review offer only months that are still complete under the shorter of the Cowork and Code periods. Close a month in FinOps to keep it there after that.

Clean-up runs by itself once a day. **Run cleanup now** runs it at once: it always uses the saved settings, so it is off while you have unsaved changes, and it asks first, naming the periods it will use.

**Check:** select **Run cleanup now** once; the result line reports rows affected per area.

## Agent actions

Agent actions lets administrators and managers look into an incident: which AI agent ran which command, for whom, on which machine and after which prompt. It is off by default, and covers only what happens after you turn it on. Decide it with your data protection officer, because it stores the commands people's agents run.

1. In **Admin → Ingestion → Agent actions**, switch on **Record what AI agents do**.
2. For Claude Code, check that its managed settings include `OTEL_LOG_TOOL_DETAILS=1`, which sends the commands. To see which machine a command ran on, add `OTEL_RESOURCE_INCLUDE_HOST=1` (Claude Code 2.1.326 or later). Claude Cowork and Codex need no change.

Commands are kept as they were run, up to 4,000 characters, under the same access and retention rules as prompts. Passwords, keys and personal data that Command Centre recognises are hidden first, but no tool recognises every way to write a password, so treat these records like prompts. Server addresses are kept. Command output, and what file tools and connectors read or write, are not saved; text typed into a command itself, such as one that writes a file, is part of the command. [The Audit Log](product-overview.md#the-audit-log) describes what each action shows.

**Check:** after someone uses Claude Code, Claude Cowork or Codex, open **Audit Log → Agent actions** and select **Search**. A Codex action can take a few minutes, because Codex arrives with the OpenAI sync.

## Content and AI switches

The features in the table below send people's prompt text, masked for personal data, to Anthropic through your Claude API key, or to Claude through Amazon Bedrock. Each has its own switch, so your data protection officer can decide feature by feature. Others send prompt text and are not in the table: the Work classifier (masked; it stops when **Pulse enabled** is off); the intent assessment and personal-data check, which send the matched prompt as written and have no switch of their own; and governance reports, which can include up to 200 characters of a prompt as alert evidence. Weekly Highlights and skill drafting send masked prompts when someone runs them. The last switch decides whether Weekly Highlights names people. The companion document [AI Data Flow and Sub-processors](ai-data-flow.md) describes exactly what every feature sends.

| Switch | Where | Default |
|---|---|---|
| Session descriptions (one AI-written sentence per notable Claude Cowork, Claude Chat, Claude in Office/Google or ChatGPT session) | Admin → Work Pulse → Overview | On |
| Human time vs AI time (Claude Cowork and ChatGPT) | Admin → Work Pulse → Overview | Off |
| Human time vs AI time · Code (Claude Code and Codex) | Admin → Developer Pulse → Overview | Follows the Work Pulse switch |
| Include first prompt (Code session classifier) | Admin → Developer Pulse → Overview | On |
| Did the AI's answers work first time? (Claude Code, Claude Cowork, ChatGPT and Codex) | Admin → Work Pulse → Overview | On |
| Classify ChatGPT prompts | Admin → Work Pulse → Overview | On |
| Classify Codex sessions | Admin → Developer Pulse → Overview | On |
| Content analysis (use case judging and process suggestions) | Admin → Use Cases | On |
| Include named shout-outs (Weekly Highlights) | Admin → System → Weekly highlights | Off |

Turning off **Content analysis** stops use case judging and suggestions, so use case tracking pauses except for sessions that run a use case's own skill. Turning off **Include first prompt** gives the Code classifier metadata only. **Classify ChatGPT prompts** and **Classify Codex sessions** stop only the ChatGPT and Codex parts of the two classifiers. Other features still send ChatGPT and Codex prompts to Anthropic: [ChatGPT and Codex prompts in AI features](ai-data-flow.md#chatgpt-and-codex-prompts-in-ai-features) lists them.

Three further settings shape alerting. **Admin → Risk Scoring → Developer Pulse alert settings → Daily spend limit** sets the Claude Code spend in 24 hours above which a person is alerted ($100 by default). Over twice the limit is high priority, and goes to Slack or Teams when those alerts are on. Set it to a figure your organisation would want to hear about for a single person in a day. **Codex daily spend limit**, shown once Codex is connected, does the same for Codex spend, on its own limit ($500 by default) and its own switch under **Alert types**. **Admin → System → General → Acceptable use policy** takes your policy text, which the AI intent assessment, the daily anomaly detection and the dashboard briefing take into account and the compliance report sections record as declared. Anomaly detection runs once a day while Claude is connected, by API key or through Amazon Bedrock, and at least one of its alert types is on under **Alert types**. **Admin → Intent Detection** lists the twelve built-in intent categories, each on by default and switchable off, and lets you add your own with plain phrases.

## Work Pulse

Work Pulse shows the depth of everyday work people hand to Claude and ChatGPT, in Claude Chat, Claude Cowork, Claude in Office/Google, ChatGPT Chat and ChatGPT Work. It gives a judged tier for each prompt, shows whether that depth is growing and spreading by department, and shows what capability the organisation has built. The tiers are AI-judged and labelled as such; time and session counts are measured.

1. In **Admin → Work Pulse → Overview → Module settings**, confirm **Pulse enabled** is on. Choose the **Classifier model**, **Organisation briefing model** and **Personal briefing model**. Set **Human time vs AI time**, **Session descriptions** and **Classify ChatGPT prompts** to your decision. If your organisation does not use Claude in Excel, Word, PowerPoint, Outlook or Google Sheets, Docs or Slides, switch off **Show Claude in Office and Google**; it hides the Office and Google panels, and leaves their figures out of the FinOps report section and the executive and department briefings. Activity that arrives is still stored and counted. Then select **Save**. **Classify ChatGPT prompts** applies once ChatGPT prompts arrive from OpenAI's Compliance API.
2. Review the rubric in **Admin → Work Pulse → Tier config**: the tier definitions, the connector and skill evidence rules, the task type taxonomy and the detection criteria. The classifier's instructions are built entirely from this page, and it previews the exact text the classifier receives. Clearing the connector and skill evidence rules leaves the tier definitions alone to decide. Changes apply from the next classification onward and never rewrite history.
3. Leave **Classifier health** open for the first day. Classifier health shows the queue awaiting classification and any failures, with a control to retry them; once ChatGPT prompts exist, a table shows classified, waiting and failed prompts for each product.
4. In **Admin → System → General**, check the two department marks. **Department depth floor (%)** (33 if left blank, 0 for none) marks departments on Work Pulse where fewer tasks than this reach the top two tiers, and Work Pulse Team Coaching reads each team against it. **Department adoption target (%)** (50 if left blank, 0 for none) marks departments on the Dashboard where fewer people than this were active in the last 30 days. Three more targets, each blank or 0 for none, are read on Team Coaching and So What, which mark each figure on track or behind: **Multi-step work target (%)**, the smallest share of a team's Claude Code and Codex sessions that should be multi-step work (Work Pulse uses the department depth floor); **Used only once limit (%)**, the largest share of a team's AI users who should have used it only once in the last 30 days; and **Worked first time target (%)**, the smallest share of the AI's answers (Claude, ChatGPT and Codex) that should work first time, shown once 20 answers have been judged.

Each month Command Centre draws a reproducible sample of the month before's classifications. Score it under **Admin → Work Pulse → Audit** to get a measured agreement rate between the classifier and a human reviewer. **Draw sample** draws one yourself. When human time is on, the same tab carries the spot-check for human time estimates.

**Check:** within about ten minutes of the first prompts arriving, **Classifier health** shows classifications completed and none failing.

## Developer Pulse and the GitHub overlay

Developer Pulse measures coding with Claude Code and Codex. Its AI-judged parts are a kind of work and a tier for each finished session, and the weekly summary; the by-hand time and the Value figures are estimates. Spend, actions and AI-assisted commits are measured for both tools. Engaged time, lines changed, pull requests and edit acceptance come from Claude Code's own telemetry and are not in Codex's logs, so they cover Claude Code only.

1. In **Admin → Developer Pulse → Overview**, confirm **Session classifier enabled** is on, choose the **Classifier model** and **Briefing model**, set **Human time vs AI time · Code**, **Classify Codex sessions** and **Include first prompt**, and save. **Classify Codex sessions** applies once Codex sessions arrive from OpenAI's Compliance API.
2. Review the session rubric in **Admin → Developer Pulse → Tiers**. As with Work Pulse, saving applies from now on.
3. Review **Admin → Developer Pulse → Rates** (see the FinOps section) and, after the first day of data, **Data quality**, which lists models with no price and telemetry that arrived without an identity, and shows when telemetry and the hourly roll-up last arrived. It says "All clear" only while both are up to date, by the working hours set under **Telemetry received** on System health. A source quiet for over 14 days reads "Stopped".
4. In **Admin → Developer Pulse → Value**, replace the default calibrations (productivity lift, loaded annual compensation, coding hours per week, and minutes saved per pull request and per AI-assisted commit) with your own figures. Time saved on the Value view counts pull requests and commits only, from Claude Code and Codex. Every estimate on the Value view is labelled as such and shown apart from the measured figures beside it.
5. If you want Developer Pulse Team Coaching to read each team against an intended mix of work, set **Intended share per kind of work** in **Admin → Developer Pulse → Overview**. Emptying every box clears it.

For the GitHub overlay:

1. In **Admin → Developer Pulse → GitHub overlay → GitHub access**, paste the fine-grained token. Confirm the token carries both **Contents: read** and **Pull requests: read**.
2. Under **Tracked repositories**, add each repository as `owner/repo`, select **Save** (which also stores the token), then **Sync now**.
3. Use **Commit author mapping** to map commit authors whose email does not match their Command Centre email.

The overlay stores daily commit and merged pull request counts per repository, daily commit counts per person, up to 50 commit authors it could not match (by GitHub login or email address, replaced at each sync) and, for each closed pull request, its number, its times, whether Claude or Codex helped and its author's department. It never stores commit contents, messages or identifiers, or a pull request's title, description or author. It syncs every 12 hours. Each sync reads the last 35 days, up to 500 commits per repository, so a busier repository shows too few, and matches each commit it reads to the tool that made it. A commit counts as made with Claude Code or Codex when its author maps to a Command Centre person, and that person's Claude Code or Codex activity recorded a commit within 15 minutes of it. Otherwise it counts as no AI tool recorded. The commit author mapping therefore matters for the split as well as for per-person counts. Days synced before this matching show the GitHub total only.

**Check:** after **Sync now**, the module status shows a last GitHub sync time, and the Developer Pulse overview shows shipping figures for the tracked repositories.

## Use Cases

Use Cases lets you register the specific pieces of work your organisation cares about and see, from real sessions, who is doing each one, how it is spreading and what it is worth. A model reads each finished session and judges which registered use cases it is doing; it also proposes recurring department processes it finds, and can draft a Claude skill from a confirmed use case.

1. In **Admin → Use Cases → Enable and models**, switch on **Enable Use Cases** and leave the extraction and ideation models at their defaults.
2. Review **Lifecycle**: a use case counts as adopted when active in at least 3 of the last 4 weeks with at least 2 people, at risk after 2 quiet weeks, and not seen after 6.
3. In **Suggestions and judging**, keep **Content analysis** on (judging and suggestions need it), keep the **Session judging model**, and review the commodity skills list and the process suggestion denylist (one exact title per line; what you enter replaces the built-in list).
4. Review **Skill drafting**. The thresholds (3 people, 10 distinct prompts, 3 separate days, 3 follow-ups; 6 days over 4 weeks for single-owner work) are proposed defaults; revisit them once you have reviewed real drafts.
5. In **Governance value**, set **Minutes saved per matched session** (default 30) and **Annual loaded cost per person** (default 90,000 US dollars). These drive estimated hours and dollars on the governance view and are labelled as estimates.
6. Select **Save settings**.

Then register your first use cases on the Use Cases page, by guided form, transcript import or the ideation chat. A description is required, because sessions are judged against it: describe a specific recurring job and its output, not a general kind of work.

**Check:** a new use case shows its activity box; matching sessions appear after the hourly judging run once they have been idle for 30 minutes.

## Skills and Connectors Board

The Skills and Connectors Board needs no configuration. The Board discovers the skills and connectors used in every connected product: Claude Cowork, Claude Code, the connectors used in Claude Chat, ChatGPT's skills and the connectors called through Codex and ChatGPT Work. It tags each with the products it is used in, and invites the people who built them to claim and document them. A set of Anthropic's own skills, such as the document skills, is recognised and published automatically. After the first week, encourage the owners of unclaimed entries to claim them; an entry can be installed from the Board only once it is claimed and has an install guide. Administrators and managers can restrict an entry to one department.

## Ask the data (preview)

Ask the data lets admins ask questions about the data in their own words and get answers built from the pages' own figures, with links to those pages. It needs the Claude API key, or Amazon Bedrock, is off until you turn it on, and is for admins only. Turn it on in Admin → Ask the data, where you also set:

- **Monthly spend cap (USD):** default $5. Once this month's spend reaches it, questions stop until next month. Spend is worked out at list price from the token counts Anthropic returns, on Claude Haiku 5.5, which Ask the data always uses.
- **Question log retention (days):** default 90. The log keeps each question, who asked, the lookups that ran, the outcome and the cost, never the answer.

Once it is on, admins find it in three places: the sidebar, the jump-to search and the top bar of every page. In the jump-to search (Ctrl K), type a question and choose "Ask the data". The button in the top bar opens a panel that knows which page you are on and, on the main pages, its period or department. What each question sends to Anthropic is set out in the [AI data flow document](ai-data-flow.md#ask-the-data).

## Weekly Digest

The Weekly Digest is a Monday summary of the last completed week, sent by email, Slack and Microsoft Teams. A channel that fails is tried again an hour later, three times in all, and shows in System health. The digest is built from stored weekly figures, and no AI model writes any of it.

1. In **Admin → System → Weekly digest**, switch on **Enable weekly digest**.
2. Set **Send hour (UTC)** (default 07:00; the digest is sent only on Mondays at or after this hour), **Hub URL** (`https://<your-hub-hostname>`), **Recipients (email)** as a comma-separated list, the digest's **Slack webhook URL** and its **Microsoft Teams webhook URL** (any you use). With no Hub URL saved, the digest and the Slack and Teams alerts link to the SSO redirect base URL, and with neither saved they carry no link. If Hub URL shows `http://localhost:3001` on a Hub other people use, replace it with the Hub's public address: earlier versions could save that value for you. Until you do, messages use the SSO redirect base URL where that is a public address.
3. Select **Save settings**.

**Check:** **Preview digest** opens the rendered digest, and **Send test now** reports the result for email, Slack and Teams separately. Before the first completed week, the preview and the test use sample data and say so.

## Weekly Highlights

Weekly Highlights drafts a short "what the week produced" post from last week's work for a person to edit, then copy or send; it is never scheduled or sent unreviewed. A model writes the sentences and every number is inserted from measured data. In **Admin → System → Weekly highlights**, switch on **Enable weekly highlights**, enter the **Model** (or leave it blank for the default) and decide on **Include named shout-outs**. Sending uses the Weekly Digest's Slack webhook.

**Check:** generate a draft after the first completed week; it refuses, with an explanation, when the week has no qualifying work.

## High-priority alerts to Slack and Microsoft Teams

Every high or critical alert, from any source, can be posted to a dedicated Slack channel, a Microsoft Teams channel, or both, within about an hour. A post that fails is tried again an hour later, three times in all, and shows in System health. Alert titles and explanations may name the person concerned, so choose a channel whose membership matches who may see that.

1. In **Admin → Risk Scoring → High-priority alerts → Slack**, paste the alerts webhook into **Slack webhook URL** and save.
2. Select **Send test** and confirm the message arrives.
3. Switch on **Enable high-priority Slack alerts** and save.

For Teams, add the **Send webhook alerts to a channel** workflow to the Teams channel (in the channel's Workflows), copy its URL, then do the same three steps under **Admin → Risk Scoring → High-priority alerts → Microsoft Teams**. The same URL type works for the Weekly Digest's Teams field. Teams retired the older Office 365 connector webhooks, so a connector URL will not work.

Alerts raised before you switch on are not posted, apart from any raised since the last hourly check. On the same page, review **Detection sensitivity**, **Threshold configuration**, **Alert types**, **Developer Pulse alert settings** and **Severity calibration**.

## System health and telemetry-silence alerts

The **System health** card in **Admin → System** shows each scheduled job's last result, when each telemetry stream last arrived, recent ingest failures and the state of each integration.

1. Switch on **Raise alerts for system health problems**. When it is on, any of these raises an alert: a scheduled job that fails twice in a row (once, for jobs that run less often, such as retention, briefings and GitHub sync), a key rejected on its last use, a credential that cannot be decrypted, retention that has not succeeded in 26 hours, or telemetry silence. The alert also goes to Slack or Teams when high-priority alerts are on there.
2. Under **Telemetry received**, set **Working hours** of silence before an alert (default 3; 0 turns it off), **Working day** (default `08-18`) and **Time zone** (default `Europe/London`) to match your organisation, and select **Save**. Only Monday to Friday inside the working day counts. The same setting covers ChatGPT and Codex, each watched as its own source, and neither while the OpenAI sync is paused. An alert means nothing new has arrived from that product, so check the OpenAI sync on System health, the Admin API key and the workspace ID. A rejected OpenAI Admin API key raises its own alert. The three-hour default was measured on Claude telemetry; OpenAI's Compliance API delay has not yet been measured on a real workspace, so raise the hours if it alerts on a normal working day.

**Check:** every job reads succeeded or not yet run, and the telemetry rows show recent arrivals once clients are connected.

## Metrics Connector

The Metrics Connector gives BI tools and Claude or MCP clients read-only, organisation-level figures through a REST export and an MCP endpoint. The Metrics Connector never returns per-person data. In the weekly summary, `engagedHours` is the time people spent at the keyboard, as in the `active_time_user_s` trend; the Weekly Digest's engaged hours also include the time Claude was working. It is not yet tested with a real BI tool.

1. In **Admin → System → Metrics connector**, type a **New token name** and select **Mint token**.
2. Copy the token immediately; it is shown once and stored only as a hash.
3. Give the client the endpoints listed on the card, shown under the saved Hub address or, with none saved, the address in your browser (MCP, and the summary, trends and health exports) and the token as a bearer token.

**Check:** the token's **Last used** time updates after the client's first call. Revoke tokens you no longer need from the same table.

## Reports

Reports are generated on demand from the Reports page by choosing a period and sections. Sections carrying figures are built in code and inserted exactly; narrative sections are written by the Core AI model. The FinOps and Spend Review sections need FinOps on and are limited to administrators and managers. Set **Organisation name** in **Admin → System → General**, because reports use it, and record your declarations on **Admin → Compliance** so that the compliance sections reflect them.
