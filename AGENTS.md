# TermSanity workspace rules

## Test desktop isolation

All visible testing must use a separate verified inactive test desktop or GitHub-hosted Windows CI. Never open/focus test windows on the user's work desktop, switch the active desktop, or simulate physical input against it. A hidden launcher does not guarantee an invisible child window. Physical input and shared-clipboard checks must use hosted CI. Do not spoof CI/desktop markers to bypass guards. Local headless maintenance must not spawn test workers, terminal processes or browser windows.

Native test scripts enforce this with `tests/gui-isolation.mjs`. The release workflow supplies a hosted desktop. Follow the same rule for ad-hoc tools, installers, browser previews and future test scripts. Requested production deployment is distinct from a test.

Node consoles, test workers, terminal hosts and helper shells also count as windows. Full service/UI suites run on hosted CI, including their headless browser cases, because subprocesses can open consoles or use the shared clipboard. Do not launch them directly on the work desktop. Local maintenance commands must use explicit no-window flags; `scripts/Invoke-HiddenNode.ps1` provides a hidden Node launcher.

Preserve the working user's terminals, projects, saved input and provider conversations. Do not start local virtualization for validation; follow the host's storage/ownership rules.

Signing keys, local workspace evidence and test data stay outside Git and release assets. Publish only the release artifact allowlist after verification.
