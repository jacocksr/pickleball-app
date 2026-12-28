import { gifBytes, stillGif, MAX_AVATAR_CHARS } from '../public/avatar-gif.js';
import avatarCatalog from '../public/images/avatars/catalog.json' with { type: 'json' };

// Owner-scoped preferences. Only the allowlisted visual fields are projected
// into the roster; uploaded photos require separate explicit permission.
export const PROFILE_STYLE_SCHEMA = `CREATE TABLE IF NOT EXISTS player_profile_styles (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL,
  avatar TEXT NOT NULL CHECK(avatar IN ('initials','ball','trophy','player','photo')),
  font TEXT NOT NULL CHECK(font IN ('dink','sport','classic')),
  color TEXT NOT NULL CHECK(color IN ('mint','blue','gold','plum','coral','slate')),
  photo TEXT,
  updated_at INTEGER NOT NULL,
  CHECK ((avatar='photo' AND photo IS NOT NULL AND length(photo)<=80000) OR (avatar<>'photo' AND photo IS NULL))
)`;
export const PROFILE_STYLE_V2_SCHEMA = `CREATE TABLE IF NOT EXISTS player_profile_styles_v2 (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL,
  avatar TEXT NOT NULL CHECK(avatar IN ('initials','ball','trophy','player','photo') OR (avatar LIKE 'preset:%' AND length(avatar) BETWEEN 8 AND 47)),
  font TEXT NOT NULL CHECK(font IN ('dink','sport','classic')),
  color TEXT NOT NULL CHECK(color IN ('mint','blue','gold','plum','coral','slate','garnet')),
  photo TEXT,
  updated_at INTEGER NOT NULL,
  CHECK ((avatar='photo' AND photo IS NOT NULL AND length(photo)<=80000) OR (avatar<>'photo' AND photo IS NULL))
)`;
// Extra accents extend the existing appearance record without replacing its
// constrained table or duplicating private photo data.
export const PROFILE_ACCENT_SCHEMA = `CREATE TABLE IF NOT EXISTS player_profile_accent_colors (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL,
  color TEXT NOT NULL CHECK(color IN ('teal','indigo','orange','lime','rose'))
)`;
export const EXTENDED_ACCENTS = Object.freeze({teal:'mint',indigo:'plum',orange:'gold',lime:'mint',rose:'coral'});
export const PROFILE_PHOTO_SHARING_SCHEMA = `CREATE TABLE IF NOT EXISTS player_profile_photo_sharing (
  workos_user_id TEXT PRIMARY KEY,
  player_id INTEGER NOT NULL
)`;
export const DEFAULT_APPEARANCE = Object.freeze({ avatar: 'initials', font: 'dink', color: 'mint', photo: null });
const AVATARS = new Set(['initials','ball','trophy','player','photo']);
const FONTS = new Set(['dink','sport','classic']);
const COLORS = new Set(['mint','blue','gold','plum','coral','slate','garnet',...Object.keys(EXTENDED_ACCENTS)]);
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PRESETS = new Set((Array.isArray(avatarCatalog) ? avatarCatalog : []).filter(item => item && typeof item.id === 'string' && SLUG.test(item.id) &&
  typeof item.label === 'string' && item.label.trim().length > 0 && item.label.length <= 40).map(item => item.id));
function allowedAvatar(value, presets = PRESETS) {
  return AVATARS.has(value) || (typeof value === 'string' && value.startsWith('preset:') &&
    SLUG.test(value.slice(7)) && presets.has(value.slice(7)));
}
const MAX_PHOTO = MAX_AVATAR_CHARS;

// The browser crops and re-encodes static photos into square JPEGs. Reject
// arbitrary URLs, SVGs, large payloads, and images that declare larger pixels
// even if a modified client bypasses that processing.
function boundedJpeg(value) {
  if (typeof value !== 'string' || value.length > MAX_PHOTO || !value.startsWith('data:image/jpeg;base64,')) return false;
  const payload = value.slice('data:image/jpeg;base64,'.length);
  if (!payload || payload.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) return false;
  let bytes;
  try { bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0)); } catch { return false; }
  if (bytes.length < 20 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) return false;
  let p = 2;
  // Locate JPEG SOF dimensions before scan data. Only common baseline,
  // extended sequential and progressive 8-bit JPEGs are accepted.
  while (p + 3 < bytes.length) {
    if (bytes[p++] !== 0xff) return false;
    while (bytes[p] === 0xff) p++;
    const marker = bytes[p++];
    if (marker === 0xda || marker === 0xd9 || p + 2 > bytes.length) return false;
    const length = bytes[p] * 256 + bytes[p + 1];
    if (length < 2 || p + length > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (length < 8 || bytes[p + 2] !== 8) return false;
      const height = bytes[p + 3] * 256 + bytes[p + 4];
      const width = bytes[p + 5] * 256 + bytes[p + 6];
      return width === height && width > 0 && width <= 256;
    }
    p += length;
  }
  return false;
}

function boundedPhoto(value) { return boundedJpeg(value) || !!gifBytes(value); }

export function validateAppearance(value, need, presets = PRESETS) {
  need(value && typeof value === 'object' && !Array.isArray(value), 'Choose a profile appearance.');
  need(allowedAvatar(value.avatar, presets) && FONTS.has(value.font) && COLORS.has(value.color), 'Choose a supported avatar, name style and accent.');
  const photo = value.avatar === 'photo' ? value.photo : null;
  need(value.avatar !== 'photo' || boundedPhoto(photo), 'Upload a square profile photo using the image picker.');
  return { avatar: value.avatar, font: value.font, color: value.color, photo, ...(value.avatar === 'photo' && value.sharePhoto === true ? { sharePhoto: true } : {}) };
}

export async function readAppearance(db, workosUserId, playerId) {
  const current = await db.prepare(`SELECT v.avatar,v.font,COALESCE(a.color,v.color) AS color,v.photo
    FROM player_profile_styles_v2 v LEFT JOIN player_profile_accent_colors a
      ON a.workos_user_id=v.workos_user_id AND a.player_id=v.player_id
    WHERE v.workos_user_id=? AND v.player_id=?`)
    .bind(workosUserId, playerId).first();
  // Keep old profiles readable until each owner saves their appearance again.
  const row = current || await db.prepare('SELECT avatar,font,color,photo FROM player_profile_styles WHERE workos_user_id=? AND player_id=?')
    .bind(workosUserId, playerId).first();
  if (!row || !allowedAvatar(row.avatar) || !FONTS.has(row.font) || !COLORS.has(row.color) ||
      (row.avatar === 'photo' && !boundedPhoto(row.photo))) return { ...DEFAULT_APPEARANCE };
  const shared = current && row.avatar === 'photo' && await db.prepare('SELECT 1 FROM player_profile_photo_sharing WHERE workos_user_id=? AND player_id=?').bind(workosUserId, playerId).first();
  return { avatar: row.avatar, font: row.font, color: row.color, photo: row.avatar === 'photo' ? row.photo : null, ...(shared ? { sharePhoto: true } : {}) };
}


// Only linked, active player IDs are eligible; no email, account IDs, session
// data or photo bytes are selected into the public roster.
export function publicAppearance(row) {
  if (!row.avatar || !FONTS.has(row.font) || !COLORS.has(row.color)) return null;
  const sharedPhoto = row.avatar === 'photo' && Number.isSafeInteger(row.photoRevision) && row.photoRevision > 0;
  const avatar = sharedPhoto || (row.avatar !== 'photo' && allowedAvatar(row.avatar)) ? row.avatar : 'initials';
  return { avatar, font: row.font, color: row.color, ...(sharedPhoto ? { photoRevision: row.photoRevision } : {}) };
}

export async function sharedPhotoBytes(db, playerId, still = false) {
  if (!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='player_account_links'").first()) return null;
  const row = await db.prepare(`SELECT v.photo FROM player_profile_styles_v2 v
    JOIN player_profile_photo_sharing s ON s.workos_user_id=v.workos_user_id AND s.player_id=v.player_id
    JOIN player_account_links l ON l.workos_user_id=v.workos_user_id AND l.player_id=v.player_id
    JOIN players p ON p.id=v.player_id AND p.deleted_at IS NULL
    WHERE v.player_id=? AND v.avatar='photo'`).bind(playerId).first();
  if (!row) return null;
  const gif = gifBytes(row.photo);
  if (gif) return { bytes: still ? stillGif(gif) : gif, type: 'image/gif' };
  if (!boundedJpeg(row.photo)) return null;
  return { bytes: Uint8Array.from(atob(row.photo.slice('data:image/jpeg;base64,'.length)), c => c.charCodeAt(0)), type: 'image/jpeg' };
}
