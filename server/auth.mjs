import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  createUser,
  findUserById,
  findUserByName,
  getOrCreateSecret,
  hashRecoveryCode,
  newRecoveryCode,
  updateCredentials,
} from './store.mjs';

const COOKIE = 'wedou_session';
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const SECRET = getOrCreateSecret();

function b64url(value) {
  return Buffer.from(value).toString('base64url');
}

function sign(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const signature = createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function verify(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expected = createHmac('sha256', SECRET).update(`${header}.${body}`).digest();
  let actual;
  try {
    actual = Buffer.from(signature, 'base64url');
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function checkPassword(password, salt, hash) {
  const candidate = scryptSync(password, salt, 64);
  const stored = Buffer.from(hash, 'hex');
  return candidate.length === stored.length && timingSafeEqual(candidate, stored);
}

export function publicUser(user) {
  return { id: user.id, username: user.username, createdAt: user.createdAt };
}

export function register(username, password) {
  if (findUserByName(username)) throw new Error('该用户名已被使用');
  const { salt, hash } = hashPassword(password);
  const recoveryCode = newRecoveryCode();
  const user = createUser({
    username,
    passwordHash: hash,
    salt,
    recoveryHash: hashRecoveryCode(recoveryCode),
  });
  return { user, recoveryCode };
}

export function login(username, password) {
  const user = findUserByName(username);
  if (!user || !checkPassword(password, user.salt, user.hash)) throw new Error('用户名或密码不正确');
  return user;
}

/** Recovery codes replace email-based reset: no external service, no credentials. */
export function resetPassword(username, recoveryCode, newPassword) {
  const user = findUserByName(username);
  if (!user || !user.recoveryHash) throw new Error('用户名或恢复码不正确');
  const supplied = Buffer.from(hashRecoveryCode(recoveryCode), 'hex');
  const stored = Buffer.from(user.recoveryHash, 'hex');
  if (supplied.length !== stored.length || !timingSafeEqual(supplied, stored)) {
    throw new Error('用户名或恢复码不正确');
  }
  const { salt, hash } = hashPassword(newPassword);
  const nextCode = newRecoveryCode();
  updateCredentials(user.id, hash, salt, hashRecoveryCode(nextCode));
  return { user: { ...user, hash, salt }, recoveryCode: nextCode };
}

/**
 * 判定当前请求是否经 HTTPS 到达。
 *
 * 服务跑在隧道/反代后面，TLS 在外层终结，Node 看到的始终是明文连接，
 * 因此只能读 `X-Forwarded-Proto`。`SECURE_COOKIE` 可强制覆盖：
 * `=1` 强制带 Secure，`=0` 强制不带（本地明文调试用）。
 */
export function isSecureRequest(req) {
  const override = process.env.SECURE_COOKIE;
  if (override === '1') return true;
  if (override === '0') return false;
  const proto = String(req?.headers?.['x-forwarded-proto'] ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return proto === 'https';
}

export function setSession(req, res, user) {
  const token = sign({ sub: user.id, exp: Date.now() + SESSION_MS });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_MS,
    // 明文直连时不能带 Secure：浏览器会直接拒收该 Cookie，表现为「登录成功却仍是未登录」
    secure: isSecureRequest(req),
  });
}

export function clearSession(req, res) {
  // 属性必须与下发时一致，否则浏览器认为不是同一个 Cookie，清不掉
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: isSecureRequest(req) });
}

export function userFromRequest(req) {
  const payload = verify(req.cookies?.[COOKIE]);
  if (!payload) return null;
  return findUserById(payload.sub);
}

export function requireUser(req, res) {
  const user = userFromRequest(req);
  if (!user) {
    res.status(401).json({ error: '请先登录' });
    return null;
  }
  return user;
}
