-- Which platform a judged session ran on (claude: otel/compliance; chatgpt_chat, chatgpt_work,
-- codex), so the reply-outcome panels can follow the All / Claude / OpenAI switch.
ALTER TABLE "reply_outcome_sessions" ADD COLUMN IF NOT EXISTS "source" text;
