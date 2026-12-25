/**
 * Reset the admin password from the command line.
 *
 * Usage:  node src/reset-password.ts [new-password]
 * With no argument a random password is generated and printed once; the next
 * /admin visit then forces a change. An explicit password is not echoed.
 *
 * Also clears every enrolled second factor (TOTP and passkeys) and rotates the
 * session secret, signing out every session. Local container-shell access is
 * the lockout recovery path.
 *
 * In the container (forgot your password?):
 *   docker exec -it profile-page node src/reset-password.ts
 *   docker exec -it profile-page node src/reset-password.ts 'my-new-password'
 */
import { randomBytes } from 'node:crypto';
import { generateBootstrapPassword, hashPassword } from './auth.ts';
import { RETIRED_BOOTSTRAP_PASSWORD, loadConfig } from './config.ts';
import { clearChallenges, clearPasskeys, getAuth, openDatabase, saveAuth } from './db.ts';

const config = loadConfig();
const db = openDatabase(config);
const existing = getAuth(db);
if (existing === undefined) {
  console.error('No auth record found — the app will create one with a generated bootstrap password on first run.');
  process.exit(1);
}
const provided = process.argv[2];
if (provided === RETIRED_BOOTSTRAP_PASSWORD) {
  console.error(`Password must not be the retired default "${RETIRED_BOOTSTRAP_PASSWORD}".`);
  process.exit(1);
}
const password = provided ?? generateBootstrapPassword();
if (password.trim().length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const salt = randomBytes(16).toString('hex');
saveAuth(db, {
  ...existing,
  passwordHash: hashPassword(password, salt),
  passwordSalt: salt,
  sessionSecret: randomBytes(32).toString('hex'),
  totpSecret: '',
  totpEnabled: false,
  totpLastStep: -1,
  mustChangePassword: provided === undefined,
});
clearPasskeys(db);
clearChallenges(db);
db.close();
if (provided === undefined) {
  console.log(`Generated admin password: ${password}`);
  console.log('Sign in at /admin and choose your own password when prompted.');
} else {
  console.log('Admin password updated.');
}
console.log('Two-factor authentication and passkeys cleared.');
console.log('Restart the app for the change to take effect: docker compose restart profile-page');
