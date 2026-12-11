# Openside contributor instructions

## Feature access

- Ask the maintainer whether each new user-facing feature belongs in **All** or **Paid only** unless they already specified it. Propose **Paid only** by default and use that default if no other classification is given.
- **All** means no paid entitlement is required. Existing sign-in, role, and ownership checks still apply.
- **Paid only** means an active Pro entitlement, whether the account uses Openside's infrastructure or its own. Configuring self-host keys does not grant paid access.
- Enforce paid access on the server and reflect it in the UI. Keep safety and ownership actions such as stopping a stream, closing a request, and revoking an existing link available to authorized owners.
- Keep recording reliability, security, and bug fixes available to everyone who can use the affected feature.
