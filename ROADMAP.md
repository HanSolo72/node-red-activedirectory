# Roadmap

## First public release

Local candidate: **0.9.1**. Internal test builds are not public releases. The GitHub repository remains private pending review; nothing is published to npm or the Node-RED catalog.

Implemented: shared LDAP/LDAPS configuration, guided object lookup, authentication, recursive/primary-group membership, raw queries, safe account/group/attribute writes, editable attribute suggestions, multiDn, English/German help and eight manual example flows.

## Verification completed

- Six offline combinations: Node.js 22.9.0 and 24.22.2 with Node-RED 4.0.0, 4.1.18 and 5.0.10. Windows tests and smoke checks passed; Ubuntu CI passed for the initial source snapshot. These use test doubles or blocked AD access.
- Internal live read suite: 37 passed. Corrected write follow-up: 26 dry-run and 17 write checks passed after replacing countryCode clear with set/reset.
- All 53 attribute suggestions: 105 dry-run and 105 write checks passed, with independent reads and restored values.
- multiDn on secretary: 11 dry-run and 11 write-phase checks, six Modifies, independently verified original state.
- Read-only bind: group/attribute writes rejected with LDAP 50. Account actions stopped at unreadable prerequisite flags, so their write-denial path is not live-verified.

These overlapping internal runs are scoped evidence, not a complete live test of the current package. README records the initial countryCode failure, skipped unlock cases, environments and restoration details.

## Before public distribution

- Review the corrected README, examples and English screenshots.
- Review the final snapshot for sensitive information and preserve the one-root-commit publication requirement; do not publish internal history or tags without authorization.
- Run tests/package checks for the exact candidate and recheck dependencies before npm publication.
- Publish to GitHub, npm and the Node-RED catalog only when separately authorized.

## Remaining validation

- Active and expired account locks; account-write denial after readable prerequisites; other delegated permissions.
- Actual DC failover and lost Modify responses.
- Cross-domain membership, large directories and related-lookup paging.
- Linux live AD/trust stores and Windows service identities.
- Broader editor/platform coverage, remaining English runtime status messages and lint tooling.

## Optional extensions

- Full configurable user-group lists in Object lookup.
- Object move/rename and password reset/change, with their own safety model and acceptance tests.
