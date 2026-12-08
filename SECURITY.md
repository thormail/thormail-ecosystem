# Security

## Report a problem

Do not open a public issue. In the GitHub page of this repository, open **Security** and choose **Report a vulnerability**. Only the maintainers can read it. You can also write to <security@thormail.io>.

Write the package and version, what somebody could do, and the steps to see it. Use your own installation and invented data, and never send real credentials.

ThorMail is made by volunteers. There is no fixed time for an answer and no reward, but security goes before any other work. We tell you when it is fixed, and name you in the notes if you want. Fixes are made for the latest version of each package.

A problem in the ThorMail core goes to [its own policy](https://github.com/thormail/thormail/blob/main/SECURITY.md).

## What to know about the adapters

- **An adapter has full access to ThorMail.** It runs inside the backend and the workers. Install adapters from authors you trust. The review of the dashboard helps you decide, but it does not isolate the code.
- **Our packages are published by the CI** with npm Trusted Publishing and provenance: each version links to the commit and the run that made it. There is no npm token to steal.
- **Our adapters send data only to their provider**, have no telemetry and no install scripts, and keep the code readable (not minified) in `dist/`.
- **Webhook addresses are public.** Fill in the signing secret of each adapter that has one, so a notice that the provider did not send is refused. The README of each adapter says which one.
- **Keep dependencies few.** Every dependency is more code to trust. `pnpm audit` runs in the CI.
