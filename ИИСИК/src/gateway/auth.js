'use strict';
const grpc = require('@grpc/grpc-js');
const { loadProto } = require('../common/grpc');
const host = process.env.HOST || '127.0.0.1';
const client = new (loadProto('auth.proto').auth.AuthService)(`${host}:${Number(process.env.AUTH_PORT || 4100)}`, grpc.credentials.createInsecure());
function authRpc(method, request) {
  return new Promise((resolve, reject) => client[method](request, { deadline: Date.now() + Number(process.env.RPC_TIMEOUT_MS || 2000) }, (err, value) => err ? reject(err) : resolve(value)));
}
module.exports = { login: input => authRpc('Login', input), verifyToken: token => authRpc('ValidateToken', { token }), logout: token => authRpc('Logout', { token }) };
