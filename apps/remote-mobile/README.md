# FluxAgent Desktop Remote Control

Browser PWA for controlling an authorized FluxAgent Desktop runtime. Run development commands at the repository root.

```bash
npm install
npm run dev:remote
```

Deploy the static `apps/remote-mobile/dist` directory through trusted HTTPS. The PWA does not require a FluxAgent account or a hosted API. It connects to the endpoint embedded in the one-time pairing invite and keeps the device private key in IndexedDB.

Plain HTTP is accepted only for loopback debugging (`localhost`, `127.0.0.0/8`, or `::1`). A phone browser must use a trusted HTTPS endpoint because Web Crypto, camera access, and service workers require a secure context.

The PWA encrypts its saved connection and device private keys with a non-extractable AES-GCM key stored by the same browser origin. The connection record contains ciphertext; this is not an OS keychain or a guarantee against copying the browser profile. Script running in the origin can still request decryption. Revoked or expired grants are cleared locally and require an explicit new desktop pairing; the PWA never silently creates a replacement identity.

Only the current encrypted vault envelope (`schemaVersion: 2`, `iv`, `ciphertext`) is accepted. The paired protocol state inside the ciphertext still uses its own `schemaVersion: 1`; these versions describe different structures. Old plaintext records and unsupported envelopes are rejected, never migrated or automatically re-encrypted. Loading an envelope with a missing local wrapping key fails without creating a replacement key. The UI treats unsupported saved state or a missing key as invalid pairing and requests explicit pairing again. Current ciphertext authentication and decrypted-payload checks remain in effect.

`npm run test:remote` uses a fresh in-memory IndexedDB implementation per vault test and synthetic device data, together with native Web Crypto. `npm run qa:remote:hidden` additionally exercises the built PWA in an isolated Electron profile with a local test host. Neither is a real phone or installed-product acceptance test. Developers should clear obsolete test records and pair again; do not copy private keys from real browser profiles into fixtures.

The Desktop can generate a directly openable URL when a Web control page is configured. The one-time pairing code is carried in the URL fragment (`#pair=...`), parsed locally, and removed from browser history before pairing. The fragment is not sent in the HTTP request for the static page.

Only one browser page controls a Desktop at a time. A second page shows an explicit takeover screen; takeover replaces the old page's short control lease without expanding its device capabilities or workspace allowlist.
