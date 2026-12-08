# Amazon SES Adapter for ThorMail

Adapter for [ThorMail](https://github.com/thormail/thormail), the free and open-source self-hosted messaging API.

> [!IMPORTANT]
> To use this adapter, you must have a running instance of **ThorMail** installed.
> This adapter is designed to be installed and managed directly from the ThorMail **Admin Panel**.

Allows you to send transactional and marketing emails via **Amazon Simple Email Service (SES)** using the official AWS SDK v3 (SESv2 Client).

## Installation

1. Go to your **ThorMail Admin Panel**.
2. Navigate to the **Adapters** section.
3. Click **Add New Adapter**.
4. Search for `thormail-adapter-ses` and click **Install**.

## Configuration

In your ThorMail dashboard, navigate to **Connections** and select **Amazon SES**.

### Required Fields

* **AWS Region**: The AWS region where your SES identity is verified (e.g., `us-east-1`).
* **Access Key ID**: Your AWS IAM User Access Key ID with SES permissions.
* **Secret Access Key**: Your AWS IAM User Secret Access Key.
* **From Email**: The sender address. **Must be verified** in your Amazon SES console (unless your account is out of Sandbox mode).

### Optional Fields

* **From Name**: The friendly name displayed to recipients.
* **Adapter Name**: Internal name for this adapter instance.
* **Custom Endpoint**: Optional custom endpoint URL. Leave empty to use default. Useful for AWS-compatible alternatives or testing with local development (e.g., LocalStack).
* **Verify SNS signatures**: Check the Amazon SNS signature of every webhook notification. Off by default, so existing installations keep working. **Turn it on** once your SNS topic sends to ThorMail.
* **SNS Topic ARN**: Required when signature checks are on. Only notifications from this topic are accepted.

## Features

* **AWS SDK v3 (SESv2)**: Built using the latest `@aws-sdk/client-sesv2` for maximum performance and security.
* **Attachment Support**: Send emails with file attachments and inline images (no external dependencies).
* **Idempotency & Tracking**: Automatically injects `ThorMail-Idempotency-Key` tag to emails for tracking in AWS Console.
* **Smart Error Handling**: Automatically detects throttling (`ThrottlingException`, `TooManyRequestsException`) and temporarily pauses sending.
* **Secure**: Uses official AWS signature version 4 authentication. Attachments only allowed from remote URLs (HTTP/HTTPS).

## Sending Attachments

Add attachments via the `data.attachments` array. The adapter supports:

* **Remote URLs**: Downloads files from HTTP/HTTPS URLs (streaming for efficiency)
* **Direct content**: Base64-encoded or raw string content
* **Inline images**: Use `cid` property for embedding images in HTML

```javascript
// Example with ThorMail API
{
  to: "user@example.com",
  subject: "Invoice Attached",
  body: "<p>Please find your invoice attached.</p><img src='cid:logo123'>",
  data: {
    attachments: [
      {
        filename: "invoice.pdf",
        path: "https://example.com/invoices/123.pdf"  // Remote URL
      },
      {
        filename: "logo.png",
        content: "base64encodedcontent...",
        contentType: "image/png",
        cid: "logo123"  // Inline image
      }
    ]
  }
}
```

> [!NOTE]
> For security, local file paths (e.g., `file://`, `/etc/passwd`) are **not allowed**. Only HTTP/HTTPS URLs are accepted.

## Getting AWS Credentials

1. Log in to your **AWS Console**.
2. Go to **IAM** > **Users** > **Create user**.
3. Name the user (e.g., `thormail-ses-user`).
4. Attach policies directly: search for and select `AmazonSESFullAccess`.
5. Create the user and copy the **Access Key ID** and **Secret Access Key**.

> [!NOTE]
> If your AWS account is in **SES Sandbox mode**, you can only send emails to verified addresses. You must request a production access limit increase to send to unverified users.

## Webhooks (delivery events)

SES sends its events through Amazon SNS. Point an HTTPS subscription of your SNS topic to the ThorMail webhook address of this adapter. Both **event publishing** (configuration sets) and **identity notifications** (bounces, complaints, deliveries) are understood.

| SES event | ThorMail status |
|---|---|
| `Delivery` | `DELIVERED` |
| `Bounce` (Permanent) | `HARD-REJECT` |
| `Bounce` (Transient, Undetermined) | `SOFT-REJECT` |
| `Reject` | `REJECTED` |
| `Complaint` | `COMPLAINED` |
| `Open` | `OPENED` |
| `Click` | `CLICKED` |
| `Send`, `DeliveryDelay`, `Rendering Failure`, `Subscription` | ignored |

SNS asks you to confirm a new subscription. The adapter never opens that address: confirm it by hand in the AWS console.

## Behavior

* **Timeouts:** every request to SES, and every attachment download, gives up after 20 seconds, before the 30 seconds that ThorMail allows. The AWS SDK does not retry by itself: ThorMail does the retries.
* **Retries:** a network error, a timeout, a throttling answer (`ThrottlingException`, `TooManyRequestsException`, `LimitExceededException`, HTTP `429`) and any `5xx` answer are temporary, so ThorMail tries again or uses another adapter. Any other answer of SES ends the message. A throttling answer also pauses the adapter for the `Retry-After` seconds, or 60 seconds if there is none.
* **Idempotency:** SES has no idempotency key. The `idempotencyKey` is sent as the `ThorMail-Idempotency-Key` tag (and as the `X-ThorMail-Idempotency-Key` header in messages with attachments), so you can find the message, but SES does not remove duplicates.
* **Webhook signature:** Amazon SNS signs every message. With **Verify SNS signatures** on, the adapter checks the signature (versions 1 and 2) with the public certificate of SNS. The certificate must come from `https://sns.<region>.amazonaws.com`, it is downloaded with a 5 second timeout, and messages older than 24 hours are refused. A wrong or missing signature makes ThorMail answer `400`. Attachments are downloaded only from `http` or `https`, without following redirects and up to 10 MB each, and a line break in a header, an address or a file name is refused. With the switch off the events are accepted without a check, so **turn it on, and set the topic ARN**. With the switch on and no topic ARN, every notice is refused. Anyone can create an SNS topic that is correctly signed by Amazon, so the topic ARN is what proves that the message comes from your account.
* **Attachments:** only web addresses (`http` or `https`) are accepted. A local path is refused.

This adapter is maintained by the ThorMail project and is not endorsed by Amazon Web Services.

## Development

From the root of the [ecosystem repository](https://github.com/thormail/thormail-ecosystem):

```bash
docker compose run --rm workspace pnpm --filter thormail-adapter-ses test
```

The tests use a mocked AWS SDK and a mocked `fetch`. They never reach Amazon.

## License

[MIT](LICENSE)
