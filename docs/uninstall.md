# Frontier Command Centre: Uninstall

Removing Command Centre has three parts: what you set in Claude and OpenAI, the keys you gave Command Centre, and what runs on your computer or server.

## 1. Stop Claude telemetry and the OpenAI sync

If you connected Claude to Command Centre:

- **Claude Code:** in claude.ai, open **Organization settings → Claude Code → Managed settings** and remove the telemetry settings. If you distributed them another way, remove the `managed-settings.json` file or the device management profile.
- **Claude Cowork:** in claude.ai, open **Organization settings → Data and Privacy → Monitoring** and clear the three fields.
- **Claude in Office/Google:** in claude.ai, open **Organization settings → Office agents → Monitoring** and clear the three fields.
- **The `otlpContentCapture` device setting:** if you set it on any machine so Claude Cowork sends prompts in full, remove it.

  On Windows, in PowerShell run as administrator:

  ```powershell
  Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Claude' -Name otlpContentCapture
  ```

  On a Mac:

  ```bash
  sudo defaults delete "/Library/Managed Preferences/$(whoami)/com.anthropic.claudefordesktop" otlpContentCapture
  ```

If you connected ChatGPT and Codex, stop the OpenAI sync: on **Admin → Access & Keys → OpenAI (ChatGPT and Codex)**, select **Remove** beside the OpenAI Admin API Key. This deletes the key and the sync position from Command Centre. If you set the key in the `OPENAI_ADMIN_API_KEY` environment variable, Remove does not clear it: delete the variable where you set it (the hub's `environment` in `docker-compose.yml`, or your cloud service's settings), then recreate the Hub. With Docker Compose, run `docker compose up -d`: a plain restart keeps the old value.

## 2. Revoke the keys you gave it

Delete or revoke each key you entered in Command Centre, where you created it:

- the Claude API key, in the Claude Console;
- the Amazon Bedrock API key, if you set one, in the AWS console;
- the Compliance Access Key, in claude.ai → Organization settings → API;
- the Analytics API key, if you set one, at [claude.ai/analytics/api-keys](https://claude.ai/analytics/api-keys);
- the Admin API key, if you set one, in the Claude Console;
- the OpenAI Admin API key, if you set one, in OpenAI's admin console;
- any GitHub token, getDX token, single sign-on client secret, Slack and Microsoft Teams webhooks, SMTP password, and the AWS access key used for the archive;
- if you used department sync, the Microsoft Graph permission User.Read.All (and User.Read, if nothing else needs it) on the app registration in Microsoft Entra ID, or the app registration itself.

## 3. Remove Command Centre

Take a backup first if you need to keep anything: see [Back up first](troubleshooting.md#back-up-first). This deletes every prompt and figure Command Centre stored, and cannot be undone.

From inside the `command-centre` folder:

```bash
docker compose --profile demo down -v --rmi local
```

This stops Command Centre, deletes its data and removes the images it built. To also remove the images it downloaded:

```bash
docker image rm postgres:16 node:22-alpine otel/opentelemetry-collector-contrib:0.167.0 busybox:1.38-musl
```

Then delete the `command-centre` folder, including `.env`.

If you used the archive, delete the archived data from your S3 bucket too.

On AWS or Azure, delete the resources you created, including the database and its backups.
