# Releases and trusted publishing

Version 0.9.1 is published on GitHub, npm and the Node-RED Flow Library. The automation below is for future stable releases; setting it up does not publish a new version.

## Current verification and compatibility

- Declared minimums remain Node.js 22.9.0 and Node-RED 4.0.0.
- Six isolated Windows x64 combinations passed: Node-RED 4.0.0, 4.1.18 and 5.0.10, each with Node.js 22.9.0 and 24.22.2.
- Every initial compatibility combination passed all 304 local tests and smoke checks for eight runtime/editor registrations, all eight examples, deployment/readback and the configuration-test endpoint. LDAP is mocked/blocked; no live AD acceptance is implied by these checks.
- Node.js 22.9.0 came from nodejs.org, checked against its official SHA-256 manifest. It was run by explicit path without replacing system Node.js or the live runtime.
- GitHub CI now specifies the same six combinations on Ubuntu. All six combinations passed on GitHub for the initial source snapshot; the corrected 0.9.1 snapshot also passed all six combinations. Linux live AD, Windows service identities, browser behavior on every version and untested intermediate/future releases remain open.

Prefer patched supported runtimes for deployment. Compatibility checks of old minimum releases are not security endorsements of those old releases. The development lockfile remains unchanged apart from the project version.

## Recorded live AD evidence (internal pre-release tests)

See README's Recorded live acceptance section for environments, phase counts, the countryCode correction, read-only-account denials, all 53 suggested attributes and multiDn. These are internal test runs, not earlier public releases. Directory state and local credentials/settings were preserved. A new documentation archive does not imply a new live AD run.

## Audit and local validation

Recorded pre-release audit: zero runtime findings; 35 moderate development findings rooted in glob/minimatch bundled through Node-RED's npm. No high/critical findings were reported. The workflow setup does not update package dependencies. Re-audit before publication; do not force incompatible dependency overrides simply to reduce the count.

```powershell
npm.cmd test
npm.cmd audit --omit=dev
npm.cmd pack --dry-run --json | node tools/check-pack.js
```

For a clean CI checkout use `npm ci` first. Do not run it against a live Windows test instance holding native-module files open. Compatibility runs use isolated copies and explicit Node-RED versions, not the live instance.

## Archive and local installation

Never overwrite existing TGZ archives. For further package changes increase the patch version and synchronize package.json, package-lock.json, README, CHANGELOG and ROADMAP.

```powershell
npm.cmd test
npm.cmd pack --json | Tee-Object -FilePath .local-test/release-0.9.1-pack.json
node tools/check-pack.js .local-test/release-0.9.1-pack.json
tar -tzf hansolo72-node-red-activedirectory-0.9.1.tgz
```

Verify embedded name/version, all eight node registrations, editor resources/translations, eight examples, license and notices. Install into an isolated user directory and smoke-test loading with AD access blocked. Compare archive hashes to preserve originals. Local AD credentials, logs, backups and test environments stay outside Git and the npm archive. `prepublishOnly` does not replace prior verification of the exact TGZ being published.

Before upgrading the local AD instance, save its flows/settings/encrypted credentials/key; check that Inject nodes cannot trigger automatically, stop the instance, install the verified TGZ, restart and compare preserved data and runtime version. Do not import the bundled examples or trigger AD operations as part of installation.

## Automated npm releases

`.github/workflows/publish.yml` runs only when a **regular GitHub Release is published**. Drafts, prereleases and ordinary pushes do not publish npm packages. There is no manual publish workflow trigger. The Node-RED catalog is not modified by this workflow.

1. Update package.json and package-lock.json to a new stable version, and synchronize README, CHANGELOG and ROADMAP. Commit the reviewed release source to main. Keep private test data, old local history and TGZ files out of Git.
2. Create a new tag `v<version>` on that main commit and publish its GitHub Release. Example: package version `0.9.2` requires tag `v0.9.2`. New release tags are intentional; never push the old internal test tags or branches.
3. The release gate checks the exact package identity, public access, tag/version/lockfile agreement, main ancestry and absence of that npm version. Network/authentication errors fail the check rather than being treated as an unused version.
4. The existing six-combination CI workflow runs as a dependency. A separate packaging job installs from the lockfile, runs tests again, builds a TGZ and checks its manifest, entries and every archived file against the checkout.
5. The archive and manifest are retained as a workflow artifact for 30 days. The publishing job downloads that artifact, checks its SHA-256 against the build job output, repeats archive/version checks and publishes **that exact archive** publicly as `latest`, using OIDC and `--ignore-scripts`. It does not rebuild or run package lifecycle scripts with publishing credentials.
6. Read-only verification waits up to about 20 minutes for npm scanning, then compares registry integrity, downloaded bytes and the `latest` tag. If verification times out, inspect npm before taking further action. Never blindly repeat a publish after an uncertain result; the preflight blocks an already-existing version.

### npm trust configuration

The package `@hansolo72/node-red-activedirectory` trusts GitHub repository `HanSolo72/node-red-activedirectory`, workflow filename `publish.yml`, with **direct npm publish allowed**. No long-lived npm token or GitHub secret is required. Only the publish job receives `id-token: write`; tests and packaging have read-only repository permissions. Actions in the publishing workflow are pinned to commit SHAs. Publishing uses Node.js 24.22.2 and npm 11.19.1 on GitHub-hosted Ubuntu.

npm requires a new trusted publisher to complete its first successful publication within two days. Otherwise the configuration expires and must be recreated before the first real release. Do not publish a dummy version just to activate it. The initial setup can be validated locally and through CI, but the first real OIDC publish remains untested until an actual release is authorized.

To recreate an expired configuration, list existing relationships with `npm trust list @hansolo72/node-red-activedirectory`, remove only the expired matching relationship using its ID, then create the publisher again:

```powershell
npm.cmd trust github @hansolo72/node-red-activedirectory --repository HanSolo72/node-red-activedirectory --file publish.yml --allow-publish --yes
```

This administrative action requires interactive npm 2FA. Do not place credentials in the repository. No GitHub environment is required by this configuration.

References: [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) and [npm publish-time scanning](https://github.blog/changelog/2026-07-28-npm-publish-time-malware-scanning-and-dual-use-metadata/).
