---
'thormail-adapter-smtp': minor
---

Rewritten in TypeScript and published as compiled, readable code in `dist/`. Now MIT licensed, with tests. The connection, greeting and socket timeouts are below the 30 seconds of ThorMail. The `headers` of a message are merged with the configured custom headers instead of replacing them. Nodemailer is updated to 10, which fixes known vulnerabilities of older versions.
