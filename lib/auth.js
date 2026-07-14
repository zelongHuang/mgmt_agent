/**
 * Auth — Role-Based Access Control with row-level permissions
 *
 * Roles:
 *   - admin:   full access to all departments, all features, can manage users
 *   - analyst: can query all data, can export, cannot manage users
 *   - viewer:  can only view data for assigned departments, no export, no SQL view
 *
 * @module lib/auth
 */

import crypto from 'node:crypto';

// ============================================================
// Constants
// ============================================================

/** Session timeout: 30 minutes. */
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
/** Lockout duration after 5 failed attempts: 15 minutes. */
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
/** Max failed attempts before lockout. */
const MAX_ATTEMPTS = 5;

/**
 * Permission matrix: which role can perform which action.
 * @type {Record<string, Set<string>>}
 */
const PERMISSIONS = {
  admin: new Set(['query', 'export', 'viewSql', 'manageUsers', 'importData']),
  analyst: new Set(['query', 'export', 'viewSql', 'importData']),
  viewer: new Set(['query']),
};

/**
 * @typedef {Object} User
 * @property {number} id
 * @property {string} username
 * @property {string} role
 * @property {string[]} departments
 * @property {number} active
 */

// ============================================================
// Password hashing (sha256 + salt)
// ============================================================

/**
 * Generate a random salt (hex string).
 * @param {number} [bytes=16]
 * @returns {string}
 */
function generateSalt(bytes = 16) {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Hash a password with the given salt using sha256.
 * @param {string} password
 * @param {string} salt
 * @returns {string}
 */
function hashPassword(password, salt) {
  return crypto.createHash('sha256').update(salt + ':' + password).digest('hex');
}

/**
 * Constant-time string comparison to avoid timing attacks.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Generate a cryptographically random session token.
 * @returns {string}
 */
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

// ============================================================
// Factory
// ============================================================

/**
 * Create an auth manager bound to a DB adapter.
 *
 * @param {object} db - DB adapter from db/adapter.js.
 * @returns {Promise<object>}
 */
export async function createAuthManager(db) {
  // ----------------------------------------------------------
  // Ensure tables exist (SQLite only — MySQL tables already exist)
  // ----------------------------------------------------------
  if (db.type === 'sqlite') {
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          salt TEXT NOT NULL,
          role TEXT DEFAULT 'viewer',
          departments TEXT DEFAULT '[]',
          active INTEGER DEFAULT 1,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS login_attempts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ip TEXT,
          username TEXT,
          success INTEGER,
          created_at TEXT DEFAULT (datetime('now'))
        );
      `);
    } catch (_) { /* may already exist */ }
  }

  // In-memory session store: token → { userId, role, departments, expiresAt }
  const sessions = new Map();

  /** Periodically purge expired sessions. */
  function purgeSessions() {
    const now = Date.now();
    for (const [token, sess] of sessions) {
      if (sess.expiresAt <= now) sessions.delete(token);
    }
  }

  // ----------------------------------------------------------
  // createUser
  // ----------------------------------------------------------
  /**
   * Create a new user.
   *
   * @param {object} p
   * @param {string} p.username
   * @param {string} p.password
   * @param {string} p.role       'admin' | 'analyst' | 'viewer'
   * @param {string[]} [p.departments]  For viewer role: departments they can see.
   * @returns {{id: number, username: string, role: string}}
   */
  function createUser(p) {
    const salt = generateSalt();
    const hash = hashPassword(p.password, salt);
    const departments = JSON.stringify(p.departments || []);
    const result = db.prepare(
      `INSERT INTO users (username, password_hash, salt, role, departments, active)
       VALUES (?, ?, ?, ?, ?, 1)`
    ).run(p.username, hash, salt, p.role || 'viewer', departments);
    return { id: Number(result.lastInsertRowid), username: p.username, role: p.role || 'viewer' };
  }

  // ----------------------------------------------------------
  // trackLoginAttempts
  // ----------------------------------------------------------
  /**
   * Check login attempt state for an IP.
   *
   * @param {string} ip
   * @returns {{locked: boolean, attemptsLeft: number, lockedUntil?: number}}
   */
  function trackLoginAttempts(ip) {
    purgeSessions();
    const now = Date.now();
    const since = new Date(now - LOCKOUT_DURATION_MS).toISOString();

    let recent = [];
    try {
      recent = db.prepare(
        `SELECT success, created_at FROM login_attempts
         WHERE ip = ? AND created_at >= ?
         ORDER BY created_at DESC LIMIT ?`
      ).all(ip, since, MAX_ATTEMPTS);
    } catch (_) {}

    const recentFailures = recent.filter(r => r.success === 0);
    if (recentFailures.length >= MAX_ATTEMPTS) {
      const last = recentFailures[0]?.created_at;
      const lockedUntil = last
        ? new Date(last).getTime() + LOCKOUT_DURATION_MS
        : now + LOCKOUT_DURATION_MS;
      const locked = now < lockedUntil;
      return {
        locked,
        attemptsLeft: 0,
        lockedUntil: locked ? lockedUntil : undefined,
      };
    }

    return {
      locked: false,
      attemptsLeft: MAX_ATTEMPTS - recentFailures.length,
    };
  }

  /**
   * Record a login attempt.
   * @param {string} ip
   * @param {string} username
   * @param {boolean} success
   */
  function recordAttempt(ip, username, success) {
    try {
      db.prepare(
        `INSERT INTO login_attempts (ip, username, success) VALUES (?, ?, ?)`
      ).run(ip, username, success ? 1 : 0);
    } catch (_) {}
  }

  // ----------------------------------------------------------
  // authenticate
  // ----------------------------------------------------------
  /**
   * Authenticate a user.
   *
   * @param {object} p
   * @param {string} p.username
   * @param {string} p.password
   * @param {string} [p.ip]
   * @returns {{userId: number, role: string, departments: string[]} | null}
   */
  function authenticate(p) {
    const ip = p.ip || 'unknown';

    // Lockout check first
    const state = trackLoginAttempts(ip);
    if (state.locked) return null;

    let user = null;
    try {
      user = db.prepare(
        `SELECT * FROM users WHERE username = ? AND active = 1`
      ).get(p.username);
    } catch (_) { return null; }

    if (!user) {
      recordAttempt(ip, p.username, false);
      return null;
    }

    const hash = hashPassword(p.password, user.salt);
    if (!safeEqual(hash, user.password_hash)) {
      recordAttempt(ip, p.username, false);
      return null;
    }

    recordAttempt(ip, p.username, true);
    let departments = [];
    try { departments = JSON.parse(user.departments || '[]'); } catch (_) {}

    return {
      userId: user.id,
      role: user.role,
      departments,
    };
  }

  // ----------------------------------------------------------
  // authorize
  // ----------------------------------------------------------
  /**
   * Check whether a role is permitted to perform an action.
   *
   * @param {string} role
   * @param {string} action  'query' | 'export' | 'viewSql' | 'manageUsers' | 'importData'
   * @returns {boolean}
   */
  function authorize(role, action) {
    const perms = PERMISSIONS[role];
    return !!perms && perms.has(action);
  }

  // ----------------------------------------------------------
  // injectRowFilter
  // ----------------------------------------------------------
  /**
   * Add a WHERE clause to a SQL statement to enforce row-level department
   * filtering for the viewer role. Admin/analyst get the SQL back unchanged.
   *
   * @param {string} role
   * @param {string[]} departments
   * @param {string} sql
   * @returns {string} Filtered SQL.
   */
  function injectRowFilter(role, departments, sql) {
    if (role === 'admin' || role === 'analyst') return sql;
    if (!departments || departments.length === 0) {
      // viewer with no departments → return nothing
      return sql.replace(/WHERE/i, 'WHERE 1=0 AND') + ' /* no-access */';
    }

    const deptList = departments.map(d => `'${d.replace(/'/g, "''")}'`).join(', ');
    const filter = `department IN (${deptList})`;

    const upper = sql.toUpperCase();
    if (upper.includes('WHERE')) {
      // Insert right after the first WHERE
      return sql.replace(/WHERE/i, `WHERE ${filter} AND `);
    }
    // No WHERE clause — insert before GROUP BY / ORDER BY / LIMIT, or append
    const insertIdx = Math.min(
      ...['GROUP BY', 'ORDER BY', 'LIMIT'].map(k => {
        const i = upper.indexOf(k);
        return i === -1 ? sql.length : i;
      })
    );
    return `${sql.slice(0, insertIdx)} WHERE ${filter} ${sql.slice(insertIdx)}`;
  }

  // ----------------------------------------------------------
  // Session management
  // ----------------------------------------------------------
  /**
   * Create a new session for a user.
   *
   * @param {number} userId
   * @param {object} [profile]  { role, departments }
   * @returns {string} session token
   */
  function createSession(userId, profile = {}) {
    purgeSessions();
    const token = generateToken();
    sessions.set(token, {
      userId,
      role: profile.role,
      departments: profile.departments || [],
      expiresAt: Date.now() + SESSION_TIMEOUT_MS,
    });
    return token;
  }

  /**
   * Destroy a session.
   * @param {string} sessionToken
   */
  function destroySession(sessionToken) {
    sessions.delete(sessionToken);
  }

  /**
   * Check whether a session token is valid (exists and not expired).
   * Refreshes the expiry on each successful check.
   *
   * @param {string} sessionToken
   * @returns {boolean}
   */
  function isSessionValid(sessionToken) {
    const sess = sessions.get(sessionToken);
    if (!sess) return false;
    if (sess.expiresAt <= Date.now()) {
      sessions.delete(sessionToken);
      return false;
    }
    // Sliding refresh
    sess.expiresAt = Date.now() + SESSION_TIMEOUT_MS;
    return true;
  }

  /**
   * Get the session payload (for retrieving role/departments).
   * @param {string} sessionToken
   * @returns {{userId, role, departments} | null}
   */
  function getSession(sessionToken) {
    if (!isSessionValid(sessionToken)) return null;
    const s = sessions.get(sessionToken);
    return { userId: s.userId, role: s.role, departments: s.departments };
  }

  return {
    authenticate,
    authorize,
    injectRowFilter,
    trackLoginAttempts,
    isSessionValid,
    getSession,
    createSession,
    destroySession,
    createUser,
    // exposed for testing
    _hashPassword: hashPassword,
  };
}

export default { createAuthManager };
