---
'thormail-adapter-telegram': minor
---

Rewritten in TypeScript, MIT licensed, with tests. New optional field `webhookSecret` checks the `X-Telegram-Bot-Api-Secret-Token` header. The bot token is removed from error messages. A subject is HTML-escaped in HTML mode. A `429` pauses the adapter. Every request has a 20 second timeout.
