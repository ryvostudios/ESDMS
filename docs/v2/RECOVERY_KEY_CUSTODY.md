# Recovery-key custody procedure — approval required for production

Proposed roles are the CEO and a separately designated authorized IT recovery
custodian. No actual individual or production key is designated by this audit.
X-08 remains open. The isolated drill keys are development-only and must never
be promoted to production.

1. Company authority designates custodians, deputies, approved physical storage,
   access approvers and an emergency contact procedure. Record key identifiers
   and custody acknowledgements without recording private material in ESDMS.
2. On an approved trusted offline workstation, each custodian generates their
   own recipient key with the reviewed `backup:keygen` tool. Arrange two
   independently protected offline copies under company-approved encryption
   and physical controls. No terminal transcript, chat, repository or ticket
   receives the private key. Secure the workstation and any transient files.
3. Provide only recipient public keys to the backup worker. Independently
   compare key identifiers with the custodians. Run an approved isolated backup
   and demonstrate that each intended custodian can restore it independently.
   This multi-recipient envelope allows either matching private key to decrypt;
   it is not cryptographic two-person approval or secret sharing.
4. Retain package manifests/key identifiers, application revision and recovery
   instructions separately from the protected application. Hold infrastructure
   credentials and security/cloud master keys through their own approved custody
   process. The recovery package does not replace those infrastructure secrets.
5. Before key rotation or custodian departure, add the replacement public key,
   create and verify a fresh package and complete an independent restore. Remove
   departing recipients from future worker configuration only after continuity
   is proved. Old ciphertext remains decryptable by its original recipients;
   removing a public key does not revoke old copies. Review exposure and retained
   packages with company authority rather than promising retroactive revocation.
6. For a lost key, preserve other custodians' access and assess compromise. A
   remaining custodian restores if required and authorizes new recipient setup.
   If every matching private key is lost, existing encrypted packages cannot be
   recovered. Never imply an application administrator can bypass encryption.
7. Emergency access requires the approved incident authority, identity checks,
   custody log and isolated restoration first. Record access, package identity,
   purpose, result and return/destruction of temporary copies without secrets.
8. Set the company's periodic restore cadence and test after key/provider or
   major schema changes. Confirm both custodians and deputies remain reachable.
   Securely destroy obsolete key copies only when retention/legal requirements
   and access to all retained encrypted recovery points have been reconciled.

Never upload unprotected private keys beside backup ciphertext or leave the only
key inside the database, server, account or machine whose loss is being covered.
No production generation, key rotation or custody assignment was performed.
