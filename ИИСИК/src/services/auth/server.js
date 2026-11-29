'use strict';
const grpc = require('@grpc/grpc-js');
const { loadProto } = require('../../common/grpc');
const { redis, issueSession, verifySession, revokeSession } = require('./index');

const host = process.env.HOST || '127.0.0.1';
const identityPort = Number(process.env.IDENTITY_PORT || 4101);
const customerPort = Number(process.env.CUSTOMER_PORT || 4102);
const identity = new (loadProto('identity.proto').identity.IdentityService)(`${host}:${identityPort}`, grpc.credentials.createInsecure());
const customer = new (loadProto('customer.proto').customer.CustomerService)(`${host}:${customerPort}`, grpc.credentials.createInsecure());
const sessions = redis();

function rpc(client, method, request) {
  return new Promise((resolve, reject) => client[method](request, { deadline: Date.now() + Number(process.env.RPC_TIMEOUT_MS || 2000) }, (err, res) => err ? reject(err) : resolve(res)));
}
async function userById(id) {
  const u = await rpc(identity, 'GetUser', { id });
  return u.id ? { id: u.id, login: u.login, role: u.role, status: u.status } : null;
}
async function principalFor(user) {
  const client = await rpc(customer, 'FindClientByUser', { id: user.id });
  const employee = await rpc(identity, 'GetEmployeeByUser', { id: user.id });
  return { userId: user.id, role: user.role, status: user.status, clientId: client.id || '', employeeId: employee.id || '' };
}
const proto = loadProto('auth.proto').auth.AuthService;
const server = new grpc.Server();
server.addService(proto.service, {
  Login: async (call, cb) => {
    try {
      const result = await rpc(identity, 'Login', call.request);
      const user = { id: result.user.id, role: result.user.role, status: result.user.status };
      const token = await issueSession(user, sessions);
      cb(null, { token, principal: await principalFor(user) });
    } catch (err) { cb({ code: grpc.status.UNAUTHENTICATED, message: 'Invalid credentials' }); }
  },
  ValidateToken: async (call, cb) => {
    try {
      const validated = await verifySession(call.request.token, sessions, userById);
      cb(null, await principalFor(validated));
    } catch (err) { cb({ code: grpc.status.UNAUTHENTICATED, message: err.message }); }
  },
  Logout: async (call, cb) => {
    try { await revokeSession(call.request.token, sessions); cb(null, { revoked: true }); }
    catch (err) { cb({ code: grpc.status.UNAUTHENTICATED, message: err.message }); }
  }
});
sessions.connect().then(() => server.bindAsync(`${host}:${Number(process.env.AUTH_PORT || 4100)}`, grpc.ServerCredentials.createInsecure(), (err, port) => {
  if (err) throw err;
  console.log(`auth gRPC service running on ${host}:${port}`);
})).catch(err => { console.error('[auth] Redis is required:', err.message); process.exit(1); });
