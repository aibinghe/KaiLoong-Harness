# Contributing

English | [中文](CONTRIBUTING.zh.md)

Bug reports, feature requests, documentation improvements and pull requests are welcome. Use [Issues](https://github.com/aibinghe/KaiLoong-Harness/issues) for reproducible bugs and proposals. For larger changes, describe the problem and intended scope in an issue before implementing them. Report vulnerabilities privately using [SECURITY.md](SECURITY.md).

## Development setup

Follow the sibling KaiLoongOs checkout and pinned kernel revision in [README.md](README.md). Use Node.js 22.13 or newer, npm and ripgrep. From the FluxAgent repository root:

```sh
npm ci
npm run ci
```

The full check covers lint, package and application builds, workspace type checks, package tests, Desktop tests, remote-control tests, and repository and architecture boundaries. Run checks appropriate to your change while developing, and include the commands and results in your pull request. Lefthook runs staged lint and whitespace checks before commits, and source checks before pushes. If dependency lifecycle scripts were skipped, run `npx lefthook install` to install the hooks.

## Changes and pull requests

Create a focused branch in your fork and open a pull request against `main`. Explain the user-visible problem, resulting behavior and validation. Keep unrelated changes separate and update documentation and fixtures when changing current interfaces or data formats. FluxAgent is still in development; do not add aliases, compatibility facades or runtime migrations for superseded development formats.

KaiLoongOs and FluxAgent are independent repositories. Kernel changes belong in [KaiLoongOs](https://github.com/aibinghe/KaiLoongOs); product UI, native drivers, application assembly and account services belong here. Cross-repository changes must identify the required kernel commit and keep `kaiLoongOsRevision` and CI checkouts aligned. Preserve both repositories' existing working changes when testing locally.

Maintainers keep `main` history linear. Before pushing a maintainer update, review the exact commit range and run `npm run check:push`, adding `npm test` or `npm run ci` in proportion to the change. Fix failed published checks with a normal follow-up commit rather than rewriting history. Platform signing, packaged applications and foreground native behavior require separate verification from source checks.

Do not commit credentials, local profiles, generated evidence, build output or research archives. Use synthetic data for fixtures and redact logs before sharing them.

## Contribution license

Unless you explicitly state otherwise, contributions intentionally submitted for inclusion in FluxAgent are made under the [Apache License 2.0](LICENSE), as described in its contribution terms. Submit only work you have the right to contribute. Preserve copyright, license and attribution notices for third-party material and identify its origin. No separate contributor license agreement is required.

KaiLoongOs remains MIT licensed, and contributions made to that repository follow its own contribution policy.
