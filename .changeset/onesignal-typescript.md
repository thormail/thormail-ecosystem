---
'thormail-adapter-onesignal': minor
---

Rewritten in TypeScript, MIT licensed, with tests. A `5xx`, a timeout or a network error is now temporary, so ThorMail retries or fails over. Every request has a 20 second timeout. The webhook header token is compared in constant time. An error answer that is not JSON no longer breaks the adapter.
