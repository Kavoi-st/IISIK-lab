'use strict';

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { createClient } = require('redis');

const ttlSeconds = Number(process.env.JWT_TTL_SECONDS || 3600);
function secret() {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and contain at least 32 characters');
  }
  return process.env.JWT_SECRET;
}

function redis(url = process.env.REDIS_URL || 'redis://127.0.0.1:6379') {
  const client = createClient({ url, socket: { reconnectStrategy: retries => retries > 0 ? false : 100 } });
  client.on('error', err => console.error('[auth.redis] error:', err.message));
  return client;
}

async function issueSession(user, client) {
  if (!user || user.status !== 'ACTIVE') throw new Error('Пользователь неактивен');
  const jti = crypto.randomUUID();
  const payload = { sub: user.id, jti };
  const token = jwt.sign(payload, secret(), { algorithm: 'HS256', expiresIn: ttlSeconds, issuer: 'appliance-auth', audience: 'appliance-gateway' });
  await client.set(`session:${jti}`, JSON.stringify({ userId: user.id }), { EX: ttlSeconds });
  return token;
}

async function verifySession(token, client, findUser) {
  const claims = jwt.verify(token, secret(), { algorithms: ['HS256'], issuer: 'appliance-auth', audience: 'appliance-gateway' });
  if (!claims.sub || !claims.jti) throw new Error('Invalid token claims');
  const session = await client.get(`session:${claims.jti}`);
  if (!session || JSON.parse(session).userId !== claims.sub) throw new Error('Session revoked or expired');
  const user = await findUser(claims.sub);
  if (!user || user.status !== 'ACTIVE') throw new Error('User is inactive');
  return { userId: user.id, role: user.role, status: user.status, jti: claims.jti };
}

async function revokeSession(token, client) {
  const claims = jwt.verify(token, secret(), { algorithms: ['HS256'], issuer: 'appliance-auth', audience: 'appliance-gateway' });
  if (claims.jti) await client.del(`session:${claims.jti}`);
}

module.exports = { redis, issueSession, verifySession, revokeSession, ttlSeconds };
