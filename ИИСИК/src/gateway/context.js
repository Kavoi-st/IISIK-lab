'use strict';

const { verifyToken } = require('./auth');

async function buildContext({ authorization }) {
  const token = (authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return { principal: null };
  try { return { principal: await verifyToken(token), token }; }
  catch (_) { return { principal: null, token }; }
}

module.exports = { buildContext };
