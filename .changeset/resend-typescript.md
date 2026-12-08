---
'thormail-adapter-resend': minor
---

Rewritten in TypeScript, MIT licensed, with tests. Webhook signatures (Svix) are verified over the raw body when `webhookSigningSecret` is set, and a wrong or missing one is now refused instead of ignored. Only network errors, timeouts, `429` and `5xx` are temporary. An attachment with a local path ends the job instead of being retried forever. Every request has a 20 second timeout.
