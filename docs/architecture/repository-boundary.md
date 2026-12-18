# Repository and release boundary

KaiLoongOs and FluxAgent are independent repositories with sibling checkouts:

```text
workspace/
  KaiLoongOs/     # public, MIT, @kailoongos/* domain packages
  FluxAgent/  # public, Apache-2.0, @fluxagent/* product packages and apps
```

FluxAgent depends on the ten `@kailoongos/*` core packages using declared exports and locked `file:../KaiLoongOs/packages/*` dependencies. Core source is maintained only in KaiLoongOs. Product CI checks out the core at an immutable commit and uses the same sibling layout. `npm ci` in FluxAgent installs the independent core dependencies as part of postinstall.

Native browser, computer and terminal drivers belong to the product and are injected into core interfaces. Workbench assembly, DOM renderer, remote protocol and localization resources are product workspaces. The localization package has no domain dependencies and follows the browser package restrictions; it does not provide host access. The root and product packages use the Apache-2.0 license. All product manifests retain `private: true` to prevent accidental npm publication; this does not restrict the source license. The historical MIT notice is retained in `LICENSE.legacy-MIT`; previously released and third-party source keep their original licensing and attribution notices.

`verify:boundary` rejects duplicate core sources, incorrect dependencies, accidental product npm publication and core-to-product dependency leaks. `verify:architecture` checks both source graphs, declared exports, type-only edges, cycles and browser/host boundaries. `verify:workspace` checks the product topology.

`build:core` builds only KaiLoongOs. `build:packages` builds the core followed by product packages. Every desktop build uses the latter. Packaging follows declared dependencies and checks both the core and product namespaces in ASAR.

See [migration and validation record](fluxagent-migration.md) and [current development format](fluxagent-current-format.md). Generated profiles, credentials, evidence and build output remain outside Git. Product publishing and signing are separate from building and testing source.
