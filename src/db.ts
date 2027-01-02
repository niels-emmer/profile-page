import { DatabaseSync } from 'node:sqlite';
import type { Config } from './config.ts';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_LINK_SETTINGS,
  DEFAULT_PROFILE,
  DEFAULT_SEED,
  DEFAULT_THEME,
} from './defaults.ts';
import type {
  BackgroundSettings,
  EntitySettings,
  Link,
  LinkSettings,
  NewLink,
  Profile,
  ThemeSettings,
} from './types.ts';
import {
  isBackgroundAttachment,
  isBackgroundPosition,
  isBackgroundRepeat,
  isBackgroundSize,
  isHexColor,
  isOpacity,
  isThemeMode,
} from './validate.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profile (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  name        TEXT NOT NULL DEFAULT '',
  tagline     TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  avatar_path TEXT,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  position    INTEGER NOT NULL DEFAULT 0,
  text        TEXT NOT NULL DEFAULT '',
  url         TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  shortlink   TEXT,
  icon_type   TEXT NOT NULL DEFAULT 'fa',
  icon_value  TEXT NOT NULL DEFAULT '',
  icon_color  TEXT,
  text_color  TEXT NOT NULL DEFAULT '#ffffff',
  color_mode  TEXT NOT NULL DEFAULT 'solid',
  color_from  TEXT NOT NULL DEFAULT '#0085ff',
  color_to    TEXT NOT NULL DEFAULT '#0085ff',
  border_color TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  session_secret TEXT NOT NULL,
  totp_secret   TEXT NOT NULL DEFAULT '',
  totp_enabled  INTEGER NOT NULL DEFAULT 0,
  totp_last_step INTEGER NOT NULL DEFAULT -1,
  must_change   INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS passkeys (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id TEXT NOT NULL UNIQUE,
  public_key    TEXT NOT NULL,
  algorithm     TEXT NOT NULL,
  counter       INTEGER NOT NULL DEFAULT 0,
  label         TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at  TEXT
);

CREATE TABLE IF NOT EXISTS used_challenges (
  challenge  TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
`;

export function openDatabase(config: Config): DatabaseSync {
  const db = new DatabaseSync(config.dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrateSchema(db);
  return db;
}

/**
 * Add columns introduced after a database was first created.
 *
 * `CREATE TABLE IF NOT EXISTS` never alters an existing table, so an older
 * database needs an explicit `ALTER TABLE`. Checking `PRAGMA table_info` first
 * makes the migration idempotent and safe to run on every boot.
 */
function migrateSchema(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(links)').all() as unknown as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === 'description')) {
    db.exec("ALTER TABLE links ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  }
  if (!columns.some((column) => column.name === 'shortlink')) {
    db.exec('ALTER TABLE links ADD COLUMN shortlink TEXT');
  }
  // A short link is active only while set; NULL is "none". A partial unique
  // index keeps two links from claiming the same slug without making the empty
  // value unique.
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS links_shortlink_unique ON links(shortlink) WHERE shortlink IS NOT NULL',
  );

  // Second-factor state added after the auth table first shipped. Additive
  // columns with defaults, so existing rows stay valid.
  const authColumns = db.prepare('PRAGMA table_info(auth)').all() as unknown as Array<{
    name: string;
  }>;
  if (!authColumns.some((column) => column.name === 'totp_secret')) {
    db.exec("ALTER TABLE auth ADD COLUMN totp_secret TEXT NOT NULL DEFAULT ''");
  }
  if (!authColumns.some((column) => column.name === 'totp_enabled')) {
    db.exec('ALTER TABLE auth ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0');
  }
  if (!authColumns.some((column) => column.name === 'totp_last_step')) {
    db.exec('ALTER TABLE auth ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT -1');
  }
  if (!authColumns.some((column) => column.name === 'must_change')) {
    db.exec('ALTER TABLE auth ADD COLUMN must_change INTEGER NOT NULL DEFAULT 0');
  }
}

/* ------------------------------- profile ------------------------------- */

interface ProfileRow {
  name: string;
  tagline: string;
  description: string;
  avatar_path: string | null;
}

export function getProfile(db: DatabaseSync): Profile {
  const row = db
    .prepare('SELECT name, tagline, description, avatar_path FROM profile WHERE id = 1')
    .get() as ProfileRow | undefined;
  if (row === undefined) return { ...DEFAULT_PROFILE };
  return {
    name: row.name,
    tagline: row.tagline,
    description: row.description,
    avatarPath: row.avatar_path,
  };
}

/** The profile row's `updated_at` (SQLite `datetime('now')`, UTC), if any. */
export function getProfileUpdatedAt(db: DatabaseSync): string | undefined {
  const row = db.prepare('SELECT updated_at FROM profile WHERE id = 1').get() as
    | { updated_at: string }
    | undefined;
  return row?.updated_at;
}

export function saveProfile(db: DatabaseSync, profile: Profile): void {
  db.prepare(
    `INSERT INTO profile (id, name, tagline, description, avatar_path, updated_at)
     VALUES (1, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       tagline = excluded.tagline,
       description = excluded.description,
       avatar_path = excluded.avatar_path,
       updated_at = datetime('now')`,
  ).run(profile.name, profile.tagline, profile.description, profile.avatarPath);
}

/* -------------------------------- links -------------------------------- */

interface LinkRow {
  id: number;
  position: number;
  text: string;
  url: string;
  description: string;
  shortlink: string | null;
  icon_type: string;
  icon_value: string;
  icon_color: string | null;
  text_color: string;
  color_mode: string;
  color_from: string;
  color_to: string;
  border_color: string | null;
}

function toLink(row: LinkRow): Link {
  return {
    id: row.id,
    position: row.position,
    text: row.text,
    url: row.url,
    description: row.description,
    shortlink: row.shortlink !== null && row.shortlink.length > 0 ? row.shortlink : null,
    iconType: row.icon_type === 'image' ? 'image' : 'fa',
    iconValue: row.icon_value,
    iconColor: row.icon_color,
    textColor: row.text_color,
    colorMode: row.color_mode === 'gradient' ? 'gradient' : 'solid',
    colorFrom: row.color_from,
    colorTo: row.color_to,
    borderColor: row.border_color,
  };
}

export function listLinks(db: DatabaseSync): Link[] {
  const rows = db
    .prepare('SELECT * FROM links ORDER BY position ASC, id ASC')
    .all() as unknown as LinkRow[];
  return rows.map(toLink);
}

export function getLink(db: DatabaseSync, id: number): Link | undefined {
  const row = db.prepare('SELECT * FROM links WHERE id = ?').get(id) as unknown as LinkRow | undefined;
  return row === undefined ? undefined : toLink(row);
}

/** The link that currently owns a short-link slug, if any. */
export function getLinkByShortlink(db: DatabaseSync, shortlink: string): Link | undefined {
  const row = db
    .prepare('SELECT * FROM links WHERE shortlink = ?')
    .get(shortlink) as unknown as LinkRow | undefined;
  return row === undefined ? undefined : toLink(row);
}

export function createLink(db: DatabaseSync, link: NewLink): number {
  const next = db
    .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS pos FROM links')
    .get() as { pos: number };
  const result = db
    .prepare(
      `INSERT INTO links
         (position, text, url, description, shortlink, icon_type, icon_value,
          icon_color, text_color, color_mode, color_from, color_to, border_color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      next.pos,
      link.text,
      link.url,
      link.description,
      link.shortlink,
      link.iconType,
      link.iconValue,
      link.iconColor,
      link.textColor,
      link.colorMode,
      link.colorFrom,
      link.colorTo,
      link.borderColor,
    );
  return Number(result.lastInsertRowid);
}

export function updateLink(db: DatabaseSync, id: number, link: NewLink): void {
  db.prepare(
    `UPDATE links SET
       text = ?, url = ?, description = ?, shortlink = ?, icon_type = ?,
       icon_value = ?, icon_color = ?, text_color = ?, color_mode = ?, color_from = ?,
       color_to = ?, border_color = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    link.text,
    link.url,
    link.description,
    link.shortlink,
    link.iconType,
    link.iconValue,
    link.iconColor,
    link.textColor,
    link.colorMode,
    link.colorFrom,
    link.colorTo,
    link.borderColor,
    id,
  );
}

export function deleteLink(db: DatabaseSync, id: number): void {
  db.prepare('DELETE FROM links WHERE id = ?').run(id);
}

/** Persist a new ordering; `ids` is the full list of link ids in display order. */
export function reorderLinks(db: DatabaseSync, ids: number[]): void {
  const stmt = db.prepare('UPDATE links SET position = ? WHERE id = ?');
  ids.forEach((id, index) => stmt.run(index, id));
}

/* ------------------------------ settings ------------------------------- */

export function getSetting(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

export function setSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(key, value);
}

/** A stored setting as a nullable string: missing or empty becomes null. */
function nullableSetting(db: DatabaseSync, key: string): string | null {
  const value = getSetting(db, key);
  return value !== undefined && value.length > 0 ? value : null;
}

function getBackground(db: DatabaseSync, key: string): BackgroundSettings {
  const imagePath = getSetting(db, `${key}.imagePath`);
  const size = getSetting(db, `${key}.size`);
  const position = getSetting(db, `${key}.position`);
  const repeat = getSetting(db, `${key}.repeat`);
  const attachment = getSetting(db, `${key}.attachment`);
  const color = getSetting(db, `${key}.color`);
  const opacity = getSetting(db, `${key}.opacity`);
  const parsedOpacity = opacity !== undefined ? Number.parseInt(opacity, 10) : Number.NaN;
  return {
    imagePath: imagePath !== undefined && imagePath.length > 0 ? imagePath : null,
    size: isBackgroundSize(size) ? size : DEFAULT_BACKGROUND.size,
    position: isBackgroundPosition(position) ? position : DEFAULT_BACKGROUND.position,
    repeat: isBackgroundRepeat(repeat) ? repeat : DEFAULT_BACKGROUND.repeat,
    attachment: isBackgroundAttachment(attachment) ? attachment : DEFAULT_BACKGROUND.attachment,
    color: isHexColor(color) ? color : null,
    opacity: isOpacity(parsedOpacity) ? parsedOpacity : DEFAULT_BACKGROUND.opacity,
  };
}

function saveBackground(db: DatabaseSync, key: string, bg: BackgroundSettings): void {
  setSetting(db, `${key}.imagePath`, bg.imagePath ?? '');
  setSetting(db, `${key}.size`, bg.size);
  setSetting(db, `${key}.position`, bg.position);
  setSetting(db, `${key}.repeat`, bg.repeat);
  setSetting(db, `${key}.attachment`, bg.attachment);
  setSetting(db, `${key}.color`, bg.color ?? '');
  setSetting(db, `${key}.opacity`, String(bg.opacity));
}

export function getTheme(db: DatabaseSync): ThemeSettings {
  const defaultMode = getSetting(db, 'theme.defaultMode');
  return {
    backgroundDark: getSetting(db, 'theme.backgroundDark') ?? DEFAULT_THEME.backgroundDark,
    backgroundLight: getSetting(db, 'theme.backgroundLight') ?? DEFAULT_THEME.backgroundLight,
    textDark: getSetting(db, 'theme.textDark') ?? DEFAULT_THEME.textDark,
    textLight: getSetting(db, 'theme.textLight') ?? DEFAULT_THEME.textLight,
    accentColor: getSetting(db, 'theme.accentColor') ?? DEFAULT_THEME.accentColor,
    faviconPath: getSetting(db, 'theme.faviconPath') ?? DEFAULT_THEME.faviconPath,
    ogImagePath: nullableSetting(db, 'theme.ogImagePath'),
    backgroundImageDark: getBackground(db, 'theme.backgroundImageDark'),
    backgroundImageLight: getBackground(db, 'theme.backgroundImageLight'),
    defaultMode: isThemeMode(defaultMode) ? defaultMode : DEFAULT_THEME.defaultMode,
    visitorToggle: getSetting(db, 'theme.visitorToggle') === 'true',
  };
}

export function saveTheme(db: DatabaseSync, theme: ThemeSettings): void {
  setSetting(db, 'theme.backgroundDark', theme.backgroundDark);
  setSetting(db, 'theme.backgroundLight', theme.backgroundLight);
  setSetting(db, 'theme.textDark', theme.textDark);
  setSetting(db, 'theme.textLight', theme.textLight);
  setSetting(db, 'theme.accentColor', theme.accentColor);
  setSetting(db, 'theme.faviconPath', theme.faviconPath);
  setSetting(db, 'theme.ogImagePath', theme.ogImagePath ?? '');
  setSetting(db, 'theme.defaultMode', theme.defaultMode);
  setSetting(db, 'theme.visitorToggle', theme.visitorToggle ? 'true' : 'false');
  saveBackground(db, 'theme.backgroundImageDark', theme.backgroundImageDark);
  saveBackground(db, 'theme.backgroundImageLight', theme.backgroundImageLight);
}

/* ---------------------------- link settings ---------------------------- */

/** Page-wide link options; missing keys keep the defaults (both enabled). */
export function getLinkSettings(db: DatabaseSync): LinkSettings {
  const flag = (key: string, fallback: boolean): boolean => {
    const value = getSetting(db, key);
    if (value === 'true') return true;
    if (value === 'false') return false;
    return fallback;
  };
  return {
    showHoverInfo: flag('links.showHoverInfo', DEFAULT_LINK_SETTINGS.showHoverInfo),
    openInNewWindow: flag('links.openInNewWindow', DEFAULT_LINK_SETTINGS.openInNewWindow),
  };
}

export function saveLinkSettings(db: DatabaseSync, settings: LinkSettings): void {
  setSetting(db, 'links.showHoverInfo', settings.showHoverInfo ? 'true' : 'false');
  setSetting(db, 'links.openInNewWindow', settings.openInNewWindow ? 'true' : 'false');
}

/**
 * Populate a representative default profile on first run. Idempotent: once a
 * profile row exists, nothing is touched, so later edits (including deleting
 * every link) are preserved across restarts.
 */
export function ensureSeeded(db: DatabaseSync): void {
  const hasProfile = db.prepare('SELECT id FROM profile WHERE id = 1').get() !== undefined;
  if (hasProfile) return;
  saveProfile(db, DEFAULT_SEED.profile);
  saveTheme(db, DEFAULT_SEED.theme);
  saveEntity(db, DEFAULT_SEED.entity);
  saveLinkSettings(db, DEFAULT_SEED.linkSettings);
  for (const link of DEFAULT_SEED.links) createLink(db, link);
}

/* --------------------------- identity / entity ------------------------- */

/** Split a stored newline list back into a trimmed array. */
function splitSetting(value: string | undefined): string[] {
  if (value === undefined) return [];
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function getEntity(db: DatabaseSync): EntitySettings {
  return {
    alternateName: getSetting(db, 'entity.alternateName') ?? '',
    jobTitle: getSetting(db, 'entity.jobTitle') ?? '',
    worksFor: getSetting(db, 'entity.worksFor') ?? '',
    alumniOf: splitSetting(getSetting(db, 'entity.alumniOf')),
    knowsAbout: splitSetting(getSetting(db, 'entity.knowsAbout')),
    email: getSetting(db, 'entity.email') ?? '',
    telephone: getSetting(db, 'entity.telephone') ?? '',
  };
}

export function saveEntity(db: DatabaseSync, entity: EntitySettings): void {
  setSetting(db, 'entity.alternateName', entity.alternateName);
  setSetting(db, 'entity.jobTitle', entity.jobTitle);
  setSetting(db, 'entity.worksFor', entity.worksFor);
  setSetting(db, 'entity.alumniOf', entity.alumniOf.join('\n'));
  setSetting(db, 'entity.knowsAbout', entity.knowsAbout.join('\n'));
  setSetting(db, 'entity.email', entity.email);
  setSetting(db, 'entity.telephone', entity.telephone);
}

/* ------------------------------- openpgp ------------------------------- */

/** The owner's ASCII-armored OpenPGP public key, or null when none is set. */
export function getPgpKey(db: DatabaseSync): string | null {
  const value = getSetting(db, 'pgp.publicKey');
  return value !== undefined && value.length > 0 ? value : null;
}

export function savePgpKey(db: DatabaseSync, armored: string | null): void {
  setSetting(db, 'pgp.publicKey', armored ?? '');
}

/* -------------------------------- auth --------------------------------- */

export interface AuthRecord {
  passwordHash: string;
  passwordSalt: string;
  sessionSecret: string;
  /** Pending (not yet confirmed) or active TOTP base32 secret; '' when none. */
  totpSecret: string;
  totpEnabled: boolean;
  /** Last accepted TOTP time step, for replay rejection (-1 when none). */
  totpLastStep: number;
  /** True while the one-time bootstrap password is still in use. */
  mustChangePassword: boolean;
}

export function getAuth(db: DatabaseSync): AuthRecord | undefined {
  const row = db
    .prepare(
      `SELECT password_hash, password_salt, session_secret,
              totp_secret, totp_enabled, totp_last_step, must_change
       FROM auth WHERE id = 1`,
    )
    .get() as
    | {
        password_hash: string;
        password_salt: string;
        session_secret: string;
        totp_secret: string;
        totp_enabled: number;
        totp_last_step: number;
        must_change: number;
      }
    | undefined;
  if (row === undefined) return undefined;
  return {
    passwordHash: row.password_hash,
    passwordSalt: row.password_salt,
    sessionSecret: row.session_secret,
    totpSecret: row.totp_secret,
    totpEnabled: row.totp_enabled === 1,
    totpLastStep: row.totp_last_step,
    mustChangePassword: row.must_change === 1,
  };
}

export function saveAuth(db: DatabaseSync, auth: AuthRecord): void {
  db.prepare(
    `INSERT INTO auth (id, password_hash, password_salt, session_secret,
                       totp_secret, totp_enabled, totp_last_step, must_change, updated_at)
     VALUES (1, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       password_hash = excluded.password_hash,
       password_salt = excluded.password_salt,
       session_secret = excluded.session_secret,
       totp_secret = excluded.totp_secret,
       totp_enabled = excluded.totp_enabled,
       totp_last_step = excluded.totp_last_step,
       must_change = excluded.must_change,
       updated_at = datetime('now')`,
  ).run(
    auth.passwordHash,
    auth.passwordSalt,
    auth.sessionSecret,
    auth.totpSecret,
    auth.totpEnabled ? 1 : 0,
    auth.totpLastStep,
    auth.mustChangePassword ? 1 : 0,
  );
}

/* ------------------------------ passkeys ------------------------------- */

export interface PasskeyRecord {
  id: number;
  credentialId: string;
  /** Public key as a JSON JWK. */
  publicKey: string;
  algorithm: string;
  counter: number;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface PasskeyRow {
  id: number;
  credential_id: string;
  public_key: string;
  algorithm: string;
  counter: number;
  label: string;
  created_at: string;
  last_used_at: string | null;
}

function toPasskey(row: PasskeyRow): PasskeyRecord {
  return {
    id: row.id,
    credentialId: row.credential_id,
    publicKey: row.public_key,
    algorithm: row.algorithm,
    counter: row.counter,
    label: row.label,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

export function listPasskeys(db: DatabaseSync): PasskeyRecord[] {
  const rows = db
    .prepare(
      `SELECT id, credential_id, public_key, algorithm, counter, label,
              created_at, last_used_at
       FROM passkeys ORDER BY id ASC`,
    )
    .all() as unknown as PasskeyRow[];
  return rows.map(toPasskey);
}

export function getPasskeyByCredentialId(
  db: DatabaseSync,
  credentialId: string,
): PasskeyRecord | undefined {
  const row = db
    .prepare(
      `SELECT id, credential_id, public_key, algorithm, counter, label,
              created_at, last_used_at
       FROM passkeys WHERE credential_id = ?`,
    )
    .get(credentialId) as unknown as PasskeyRow | undefined;
  return row === undefined ? undefined : toPasskey(row);
}

export function getPasskey(db: DatabaseSync, id: number): PasskeyRecord | undefined {
  const row = db
    .prepare(
      `SELECT id, credential_id, public_key, algorithm, counter, label,
              created_at, last_used_at
       FROM passkeys WHERE id = ?`,
    )
    .get(id) as unknown as PasskeyRow | undefined;
  return row === undefined ? undefined : toPasskey(row);
}

export function createPasskey(
  db: DatabaseSync,
  passkey: { credentialId: string; publicKey: string; algorithm: string; label: string },
): number {
  const result = db
    .prepare(
      `INSERT INTO passkeys (credential_id, public_key, algorithm, label)
       VALUES (?, ?, ?, ?)`,
    )
    .run(passkey.credentialId, passkey.publicKey, passkey.algorithm, passkey.label);
  return Number(result.lastInsertRowid);
}

export function deletePasskey(db: DatabaseSync, id: number): void {
  db.prepare('DELETE FROM passkeys WHERE id = ?').run(id);
}

export function updatePasskeyUsage(db: DatabaseSync, id: number, counter: number): void {
  db.prepare(
    `UPDATE passkeys SET counter = ?, last_used_at = datetime('now') WHERE id = ?`,
  ).run(counter, id);
}

export function clearPasskeys(db: DatabaseSync): void {
  db.prepare('DELETE FROM passkeys').run();
}

/**
 * Consume a WebAuthn challenge exactly once. Returns true when the challenge
 * was fresh, false when it has already been used. Expired rows are pruned on
 * each call, so the table stays bounded by the challenge TTL.
 */
export function consumeChallenge(db: DatabaseSync, challenge: string, ttlMs: number): boolean {
  const now = Date.now();
  db.prepare('DELETE FROM used_challenges WHERE expires_at <= ?').run(now);
  const result = db
    .prepare('INSERT OR IGNORE INTO used_challenges (challenge, expires_at) VALUES (?, ?)')
    .run(challenge, now + ttlMs);
  return Number(result.changes) === 1;
}

export function clearChallenges(db: DatabaseSync): void {
  db.prepare('DELETE FROM used_challenges').run();
}

/**
 * Atomically claim a TOTP time step: succeeds only when the stored
 * `totp_last_step` is strictly lower, so a code cannot be accepted twice even
 * across concurrent requests.
 */
export function claimTotpStep(db: DatabaseSync, step: number): boolean {
  const result = db
    .prepare('UPDATE auth SET totp_last_step = ? WHERE id = 1 AND totp_last_step < ?')
    .run(step, step);
  return Number(result.changes) === 1;
}
