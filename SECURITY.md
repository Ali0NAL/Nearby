# Security Policy

## Supported versions

Only the latest release gets security fixes. Nearby shares signed updates peer to peer (and fetches them from GitHub when online), then asks each user before installing, so a fix reaches the whole network quickly.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report it privately through GitHub: **Security → Report a vulnerability** on this repository ([direct link](https://github.com/Ali0NAL/Nearby/security/advisories/new)).

Include what you can: affected version, steps to reproduce, and the impact you see. Reports in English or Turkish are both fine.

You'll get a reply within a week. Once a fix is released, the advisory is published and you're credited unless you prefer otherwise.

## Scope

In scope, for example:

- Bypassing mutual TLS / fingerprint identity checks, or impersonating another device
- Writing files outside the download folder (path traversal) or overwriting existing files
- Getting an unsigned or modified update package installed
- Bypassing the app lock PIN to read chats or transfer history
- Code execution through chat messages, file names, shared folders or the phone page

Out of scope: attacks that need full control of the user's computer or account, and denial of service on a network you already control.

---

## Güvenlik açığı bildirmek (Türkçe)

Güvenlik sorunlarını **herkese açık issue olarak açmayın**. Depodaki **Security → Report a vulnerability** bölümünden ([doğrudan bağlantı](https://github.com/Ali0NAL/Nearby/security/advisories/new)) gizli olarak bildirin. Bir hafta içinde dönüş yapılır.
