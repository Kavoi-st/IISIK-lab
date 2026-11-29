'use strict';
const grpc = require('@grpc/grpc-js');
const { loadProto } = require('../../common/grpc');
const api = require('./api');
let kafkaProducer = null;

if ('customer' === 'repair') {
  try {
    const { producer } = require('../../common/kafka');
    kafkaProducer = producer;
    kafkaProducer.connect().catch(() => {});
  } catch (e) {}
}

if ('customer' === 'notification') {
  try {
    const { consumer } = require('../../common/kafka');
    const kafkaConsumer = consumer('notification-group');
    kafkaConsumer.connect().then(async () => {
      await kafkaConsumer.subscribe({ topic: 'repair-events', fromBeginning: false });
      await kafkaConsumer.run({
        eachMessage: async ({ message }) => {
          try {
            const data = JSON.parse(message.value.toString());
            if (data.clientId) {
              api.create({
                clientId: data.clientId,
                requestId: data.requestId || null,
                eventType: data.eventType || 'REPAIR_EVENT',
                title: data.title || '������ ������ ��������',
                body: data.body || ('������ ' + (data.requestId || '') + ' �������� ������')
              });
            }
          } catch (err) {}
        }
      });
    }).catch(() => {});
  } catch (e) {}
}

const protoDefinition = loadProto('customer.proto');
const serviceDef = protoDefinition['customer']['CustomerService'].service;

async function handleInvoke(call, callback) {
  try {
    if (!process.env.INTERNAL_RPC_SECRET || call.metadata.get('x-internal-key')[0] !== process.env.INTERNAL_RPC_SECRET) return callback({ code: grpc.status.PERMISSION_DENIED, message: 'Internal RPC authentication required' });
    const { method, payloadJson } = call.request || {};
    const args = payloadJson ? JSON.parse(payloadJson) : [];
    const fn = api[method];
    if (typeof fn !== 'function') {
      return callback(null, { resultJson: null, errorJson: JSON.stringify({ message: '����� ' + method + ' �� ������' }) });
    }
    const argArray = Array.isArray(args) ? args : [args];
    const res = await Promise.resolve(fn(...argArray));
    
    if ('customer' === 'repair' && ['createRequest', 'transitionRequest', 'transitionRequestForClient'].includes(method) && res && kafkaProducer) {
      kafkaProducer.send({
        topic: 'repair-events',
        messages: [{ value: JSON.stringify({ eventType: res.status || 'UPDATED', clientId: res.client_id, requestId: res.id, title: '������ ' + res.id, body: '����� ������: ' + res.status }) }]
      }).catch(() => {});
    }
    
    return callback(null, { resultJson: JSON.stringify(res || null), errorJson: null });
  } catch (err) {
    return callback(null, { resultJson: null, errorJson: JSON.stringify({ message: err.message, code: err.code || 'INTERNAL_ERROR' }) });
  }
}

const handlers = {
  Invoke: handleInvoke
};

// Map known specific proto RPCs if present
const specificHandlers = {
  GetDevice: async (call, callback) => {
    try {
      const row = api.findDeviceById(call.request.id);
      if (!row) return callback({ code: grpc.status.NOT_FOUND, message: 'Device not found' });
      callback(null, { id: row.id, model: row.model, serialNumber: row.serial_number || '', note: row.note || '' });
    } catch (err) { callback(err); }
  },
  ListDevices: async (call, callback) => {
    try {
      const devices = api.listDevicesByClient(call.request.id).map(row => ({ id: row.id, model: row.model, serialNumber: row.serial_number || '', note: row.note || '' }));
      callback(null, { devices });
    } catch (err) { callback(err); }
  },
  FindClientByUser: async (call, callback) => {
    try {
      const row = await Promise.resolve(api.findClientByUserId(call.request.id));
      if (!row) return callback(null, { id: '', userId: '' });
      return callback(null, { id: row.id, userId: row.user_id });
    } catch (err) { return callback(err); }
  },
  Login: async (call, callback) => {
    try {
      const res = await Promise.resolve(api.login(call.request));
      return callback(null, { token: res.token, user: { id: res.user.id, login: res.user.login, role: res.user.role, status: res.user.status, createdAt: res.user.created_at || '' } });
    } catch(err) { return callback(err); }
  },
  RegisterUser: async (call, callback) => {
    try {
      const res = await Promise.resolve(api.registerUser(call.request));
      return callback(null, { token: res.token || '', user: { id: res.user.id, login: res.user.login, role: res.user.role, status: res.user.status, createdAt: res.user.created_at || '' } });
    } catch(err) { return callback(err); }
  },
  ValidateToken: async (call, callback) => {
    try {
      const user = await Promise.resolve(api.findUserById(call.request.token));
      return callback(null, { id: user.id, login: user.login, role: user.role, status: user.status, createdAt: user.created_at || '' });
    } catch(err) { return callback(err); }
  }
};

for (const key of Object.keys(serviceDef)) {
  if (specificHandlers[key]) {
    handlers[key] = specificHandlers[key];
  } else if (key !== 'Invoke') {
    handlers[key] = (call, callback) => callback(null, {});
  }
}

const server = new grpc.Server();
server.addService(serviceDef, handlers);

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env['CUSTOMER_PORT'] || 4102);

server.bindAsync(`${host}:${port}`, grpc.ServerCredentials.createInsecure(), (err, boundPort) => {
  if (err) {
    console.error('������ ������� gRPC ������� customer:', err);
    process.exit(1);
  }
  console.log(`customer gRPC service running on ${host}:${boundPort}`);
});
