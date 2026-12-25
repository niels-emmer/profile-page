/**
 * Clear all second factors (TOTP and passkeys) from the command line, keeping
 * the admin password. Also rotates the session secret, signing out every
 * session. Use this when you are locked out of your second factor.
 *
 * In the container:
 *   docker exec -it profile-page node src/reset-mfa.ts
 *   docker compose restart profile-page
 */
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.ts';
import { clearChallenges, clearPasskeys, getAuth, openDatabase, saveAuth } from './db.ts';

const config = loadConfig();
const db = openDatabase(config);
const existing = getAuth(db);
if (existing === undefined) {
  console.error('No auth record found — nothing to reset.');
  process.exit(1);
}

saveAuth(db, {
  ...existing,
  sessionSecret: randomBytes(32).toString('hex'),
  totpSecret: '',
  totpEnabled: false,
  totpLastStep: -1,
});
clearPasskeys(db);
clearChallenges(db);
db.close();
console.log('Two-factor authentication and passkeys cleared. The admin password is unchanged.');
console.log('Restart the app for the change to take effect: docker compose restart profile-page');
