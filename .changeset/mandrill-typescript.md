---
'thormail-adapter-mandrill-email': minor
---

Rewritten in TypeScript, MIT licensed, with tests. When `webhookKey` is set, a wrong or missing `X-Mandrill-Signature` is refused, and the Webhook URL must be set with it (before, the check was skipped without the URL). `PaymentRequired` is now a permanent failure. Every request has a 20 second timeout, and a `429` pauses the adapter by its `Retry-After`.
