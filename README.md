# KaiLoong Harness

[中文](README.zh.md)

KaiLoong Harness is an open-source desktop productivity application licensed under [Apache-2.0](LICENSE), powered by the independently maintained [KaiLoongOs](https://github.com/aibinghe/KaiLoongOs) MIT-licensed kernel. It provides local projects, conversations, tools, approvals, browser/computer/terminal adapters, and plugins through an Electron workbench.

## Developer setup

Use Node.js 22.13+, npm and ripgrep. Clone both repositories as siblings and check out the kernel revision declared by FluxAgent:

```sh
git clone https://github.com/aibinghe/KaiLoongOs.git
git clone https://github.com/aibinghe/KaiLoong-Harness.git
cd FluxAgent
git -C ../KaiLoongOs checkout "$(node -p 'require("./package.json").kaiLoongOsRevision')"
npm ci
npm run dev:desktop
```

`npm ci` also installs the sibling kernel dependencies. The kernel source is maintained only in KaiLoongOs; product packages consume declared `@kailoongos/*` exports. Product packages use `@fluxagent/*`. Their `private: true` npm flag prevents accidental registry publication; it does not restrict the Apache-2.0 source license.

The checkout command is for a fresh sibling clone. Preserve existing working changes before changing revisions. `package.json` declares `kaiLoongOsRevision` (the immutable CI baseline) and `kaiLoongOsVersion` (the package version); they serve different purposes. Local file dependencies build the current sibling working tree, including dirty changes, so a local build is not proof of a clean pinned build. Record both repository HEADs, dirty state and source/build digests with acceptance evidence.

## Desktop editions

Both editions use the same desktop source. The build records its edition in the app and packaging checks it against the selected application identity.

| | Community (default) | Official |
| --- | --- | --- |
| Development | `npm run dev:desktop` | `npm run dev:desktop:official` |
| Build | `npm run build:desktop` | `npm run build:desktop:official` |
| Unpacked app | `npm run package:dir --workspace @fluxagent/desktop` | `npm run package:dir:official --workspace @fluxagent/desktop` |
| App name and ID | KaiLoong Harness Community · `dev.fluxagent.desktop.community` | KaiLoong Harness · `dev.fluxagent.desktop` |
| Configuration root | `~/.fluxagent-community` | `~/.fluxagent` |
| Electron data root (macOS) | `~/Library/Application Support/KaiLoong Harness Community` | `~/Library/Application Support/KaiLoong Harness` |

On Windows and Linux, Electron data lives under the corresponding app name in the system application data directory. Each edition uses its own settings, conversations and Electron data. Use distinct paths when overriding data roots for development or tests.

Community packages go to `release/community/` and Official packages go to `release/`. Use `package:mac`, `package:win` or `package:linux` in the desktop workspace for a native installer. Append `:official` to select Official. Run `npm run verify:desktop:package` for Community and append `-- --edition=official` for Official. Build packages sequentially in one checkout because they share intermediate build files.

## VPS workspaces

Open **Run locally → Add VPS** below the composer and enter the SSH host, user, port, and absolute server directory. KaiLoong Harness checks the connection and directory before saving. Use the same menu to switch locations or remove connections. Switching to local restores the most recent local directory for this app session.

You can also ask the Agent to list, add, remove, or switch VPS workspaces from the selected conversation. For example, “Add staging at deploy@staging.example.com, directory /srv/project.” Workspace changes use the current approval policy. Switching selects the location for new tasks. The calling task stays in its original workspace. Finish active tasks and close terminals on a host before removing its connection.

KaiLoong Harness uses system OpenSSH, your existing SSH keys, and `known_hosts`. For a new server, verify its host key fingerprint in Terminal and complete an SSH login first. For a host alias in SSH config, the form supplies the user and port. The server needs Python 3 and a POSIX shell.

In a VPS workspace, browse and edit UTF-8 files from the directory button and open the built-in SSH terminal. Agent file tools stay within the workspace. Agent shell commands require Full Access and run with the SSH user's permissions. Use the SSH terminal for Git. Conversations and model settings are stored locally, and past tasks remain readable after a connection is removed.

## Build and validation

Local macOS signing setup requires Homebrew OpenSSL 3 (`brew install openssl@3`). Before packaging, run `node scripts/setup-local-signing.mjs` once to create a local development signing certificate. Official signed and notarized releases still require the appropriate Apple developer credentials.

```sh
npm run build:packages
npm run type-check:all
npm test
npm run test:core
npm run test:desktop
npm run test:remote
npm run verify:boundary
npm run verify:architecture
npm run verify:workspace
```

Desktop uses macOS, Windows and Linux native shells. Signing/notarization requires the appropriate platform and developer credentials. Native computer control currently requires macOS permissions. CI is separated from core CI and pins a core commit; CI success does not substitute for foreground native acceptance.

## Model connections and accounts

Community opens the workbench without sign-in. Use **Settings → Models → Custom API connections** to add an endpoint, API key and model ID, then select the connection from the composer. Both editions support OpenAI Chat Completions, OpenAI Responses and Anthropic Messages for custom connections. Inference goes directly to the configured provider.

Official requires sign-in and supports managed KaiLoong Harness models as well as custom API connections. The private FluxAgent Cloud service handles accounts, GitHub OAuth and device sessions. Official defaults to `https://app.starwardcn.com/fluxagent-account`. For development, `FLUXAGENT_ACCOUNT_URL` can point to a loopback account service. Managed models use that service's catalog and authorization. See [product accounts](docs/architecture/product-accounts.md) and [managed desktop models](docs/architecture/desktop-managed-models.md).

The open-source license covers the repository's source code. Hosted services, model credits, provider credentials and platform signing credentials are not included with a source checkout. Custom model connections do not require KaiLoong Harness managed model access or credits; managed models require a configured account and model backend.

## Compatibility and release policy

KaiLoong Harness uses the current app identity, data directory, API, environment variables and media protocol. During development, schemas and local data are updated directly; old aliases, fallback readers and runtime migrations are not maintained. See [current development format](docs/architecture/fluxagent-current-format.md).

KaiLoong Harness is licensed under [Apache License 2.0](LICENSE). KaiLoongOs remains independently MIT licensed. Historical MIT source retains its notice in [LICENSE.legacy-MIT](LICENSE.legacy-MIT), and third-party components retain their own licenses and attribution notices. See [NOTICE](NOTICE) for attribution.

Bug reports and pull requests are welcome. Read [Contributing](CONTRIBUTING.md) before submitting changes, and use the private reporting instructions in [Security](SECURITY.md) for vulnerabilities.

See [package architecture](docs/architecture/packages.md), [repository boundary](docs/architecture/repository-boundary.md) and [migration record](docs/architecture/fluxagent-migration.md).
