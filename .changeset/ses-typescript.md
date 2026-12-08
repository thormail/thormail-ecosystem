---
'thormail-adapter-ses': minor
---

Rewritten in TypeScript, MIT licensed, with tests. SES events that arrive through Amazon SNS are now mapped to delivery statuses (delivered, bounced, rejected, complained, opened, clicked). New optional fields `verifySnsSignature` and `snsTopicArn` verify the SNS signature and the topic. The AWS SDK no longer retries by itself, so the 30 seconds of ThorMail are not used up. Throttling pauses the adapter. With signature checks on, `snsTopicArn` is required. A line break in a header or an address is refused, so a caller of the API cannot add headers such as `Bcc`. Attachments are downloaded without following redirects and up to 10 MB each.
