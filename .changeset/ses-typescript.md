---
'thormail-adapter-ses': minor
---

Rewritten in TypeScript, MIT licensed, with tests. SES events that arrive through Amazon SNS are now mapped to delivery statuses (delivered, bounced, rejected, complained, opened, clicked). New optional fields `verifySnsSignature` and `snsTopicArn` verify the SNS signature and the topic. The AWS SDK no longer retries by itself, so the 30 seconds of ThorMail are not used up. Throttling pauses the adapter.
