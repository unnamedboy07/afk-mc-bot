# UNNAMED AI

Open `/ai` from the main dashboard. The AI is disabled until configured. No new npm dependencies.

## Altare environment variables

Required:
- AI_ENABLED=true
- AI_ACCESS_TOKEN: a random private token of at least 32 characters, e.g. generate locally with `openssl rand -hex 32`.
- GROQ_API_KEY: Groq API key, if using Groq (recommended primary).
- OPENROUTER_API_KEY: optional fallback, fixed free Muse Ember 1.1 model.
- GEMINI_API_KEY and GEMINI_MODEL: optional Gemini fallback. Set GEMINI_MODEL to a model available in your project's free tier; without both values, Gemini is skipped.

At least one provider is required. Use free-tier projects/keys; quotas are controlled by the providers. Do not put any key or access token in settings.json or GitHub. Restart/redeploy after setting variables. Open /ai and enter AI_ACCESS_TOKEN, not a provider key.

Optional AI_DAILY_LIMIT defaults to 200 (range 1–1000). Local limit of 10 questions/minute, single request in flight, up to 8 previous messages and 1,800 output tokens per attempt. Usage is local in-memory counting, not authoritative provider quota. Counts reset at UTC midnight and on service restart. Fallback can consume multiple provider calls for one question. No background AI polling.

Auto order: Groq GPT-OSS 120B, Gemini (if configured), OpenRouter Muse Ember 1.1 free. A selected provider is used alone. Rate limits/errors trigger temporary cooldowns and automatic fallback only in Auto mode.

## Data and control

Questions, bounded chat history, current bot connectivity/reconnect counts, fixed diagnostic categories derived from recent bot logs, and minimal backup monitor mode/health are sent to the selected external AI service. Raw bot logs, Minecraft host console logs, chats, credentials, backup files and Drive identifiers are not automatically sent. Do not paste secrets or private player data. The app filters known deployment secrets but cannot reliably identify every arbitrary secret. Providers have their own data and billing policies.

The model is read-only. It can recommend commands or config changes but cannot execute any. Use the existing dashboard controls manually after reviewing recommendations. Existing public bot controls and backup behavior have not been changed. The new AI API requires a private bearer token; the token and conversation live only in browser-tab memory. HTTPS is required for safe use.

## Verification

After deployment:
1. Open /all, verify all four bot cards and backup section.
2. Open /ai, verify a wrong token is rejected.
3. Unlock with AI_ACCESS_TOKEN and ask "Check all four servers".
4. Test a configured provider directly with the selector and check reported usage.
5. Check the deployment log for startup errors. Set AI_ENABLED=false and redeploy to disable AI without affecting bots.
