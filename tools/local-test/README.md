# Local Node-RED / Active Directory test environment

The instance uses the installed project Node-RED, listens only on http://127.0.0.1:18880/ and keeps flows, credentials, PID and logs in the ignored `.local-test/` directory. It does not start with Windows. Existing Node-RED installations are independent.

Set your AD DNS domain in the ignored file .local-test/ad-test.json.

~~~json
{ "domain": "ad.example.com" }
~~~

AD_TEST_DOMAIN overrides this file for the current process. The connection check requires a domain.
The smoke script uses it to seed a new AD Config, with example.invalid as its offline placeholder.
To change an existing test instance target, edit its AD Config in the editor. The live suite uses that saved config.
Enter credentials through the local prompt or the Node-RED editor.

Run from the repository root in PowerShell:

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd test
npm.cmd pack
# Use the current version's TGZ; never overwrite older archives.
npm.cmd install --prefix .local-test/runtime ./hansolo72-node-red-activedirectory-0.9.1.tgz --no-audit --no-fund
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/local-test/start.ps1
node tools/local-test/smoke.cjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/local-test/check-ad.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/local-test/stop.ps1
```

The smoke script initially deploys a dedicated tab without inject nodes, verifies all eight node registrations and editor templates and performs no directory operations. Repeating it preserves existing node settings and config credentials and adds only missing smoke nodes; other flow IDs remain untouched. Keep manual test flows in a separate tab. Deploy checks do not establish correctness of every operation.

`npm test` uses local fixtures/test doubles, not a real AD. `check-ad.cjs` uses the installed TGZ's LDAP dependency for real DNS discovery and an anonymous RootDSE read, and checks LDAPS with certificate validation. A missing LDAP username/password explicitly skips the authenticated package check. Domain membership alone does not supply these credentials to ldapts.

The test machine uses Node.js 24 LTS. Both PowerShell wrappers start Node with `--use-system-ca` and `NODE_USE_SYSTEM_CA=1`, which reads the Windows certificate store directly. They clear `NODE_EXTRA_CA_CERTS` and `NODE_TLS_REJECT_UNAUTHORIZED` for the child process and restore the caller's environment afterward. No PEM export is performed or read. A historical `.local-test/domain-ca.pem` may remain on disk but is unused. No private keys are exported and no new trusted roots are installed. Certificate validation stays enabled; the AD config's Reject unauthorized certificates setting must also be enabled. For a Windows service, the Current User store belongs to its service account, not the interactive user.

For the optional read-only authenticated connection check, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/local-test/check-ad.ps1 -WithCredentials`. Enter a dedicated account in the local credential prompt; credentials are passed only to the child process and the environment is restored afterward. Alternatively, load `AD_TEST_USERNAME` and `AD_TEST_PASSWORD` into the process environment from a local secure source. Do not store secrets in tracked files or command history. The script never performs write tests or retries rejected credentials.

For full functional tests, provide dedicated test users/groups and an explicitly scoped test OU. Write operations and password resets must be tested only against those dedicated objects. The production domain is not modified by setup or smoke checks.

## Read-only functional suite

Run `node tools/local-test/run-live-readonly.cjs` from the source checkout after the TGZ is installed and the AD config has valid saved credentials and certificate validation enabled. This requires the isolated localhost instance on port 18880 and the existing `local-ad-smoke-config` configuration. It restarts that instance, temporarily installs a local result collector and deploys only lookup, LDAP query, authentication and membership nodes. Passwords are taken from the existing config inside the runtime and never sent to the test client, printed or written into flows/reports.

The suite compares actual node outputs with independent `ldapts` searches of the same existing user/groups. It covers SAM/UPN/DN lookup and authentication, custom property paths, object-not-found and malformed/missing inputs, SID/GUID byte filters, escaped UTF-8, base/one/sub scopes, page size 1, valid positive/negative group authorization, direct/nested/primary membership and primary-group ancestors. Fixtures must already exist; unavailable cases are explicitly skipped. It does not send incorrect passwords or change directory objects.

During the run, LDAP add/delete/modify/rename/extended-operation methods are blocked before transmission and attempted writes are counted. The 37-case verified run had zero writes and zero blocked write attempts. Do not operate other test flows concurrently during this brief test window. The methods are restored afterward. The runner preserves existing flows and config credentials, removes its own temporary flows and node shim, then restarts the instance to remove the temporary endpoint. Results are saved in ignored `.local-test/live-readonly-report.json`; failing runs return a nonzero exit code.

Internal live acceptance and its limitations are recorded in [README](../../README.md#recorded-live-acceptance). These were internal test builds, not earlier public releases. Read-only-account group and attribute write denials passed; account actions stopped at unreadable prerequisite flags. New live tests require explicit authorization.
