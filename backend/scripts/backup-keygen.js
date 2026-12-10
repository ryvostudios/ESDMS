import fs from "node:fs";
import { generateRecoveryKeyPair } from "../src/modules/backup/backup-crypto.js";

// npm run backup:keygen -- <private-key-file>
// Writes a NEW recovery private key to the given file (mode 600; refuses to
// overwrite) and prints the public key to configure on the backup worker
// (BACKUP_RECIPIENT_PUBLIC_KEYS). Keep the private key OFFLINE with the
// recovery custodians (docs/v2/BACKUP.md §5.3); never put it on the server.
const file = process.argv[2];
if (!file) { console.error("usage: npm run backup:keygen -- <private-key-file>"); process.exit(2); }
const pair = generateRecoveryKeyPair();
fs.writeFileSync(file, `${pair.privateKey}\n`, { mode: 0o600, flag: "wx" });
console.log(`Recovery key id: ${pair.keyId}`);
console.log(`Public key (BACKUP_RECIPIENT_PUBLIC_KEYS): ${pair.publicKey}`);
console.log(`Private key written to ${file} (mode 600). Store it with the custodians and remove it from this machine.`);
