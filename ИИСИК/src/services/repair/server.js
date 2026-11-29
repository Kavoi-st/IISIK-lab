'use strict';
const grpc = require('@grpc/grpc-js');
const { loadProto } = require('../../common/grpc');
const api = require('./api');
let kafkaProducer = null;

if ('repair' === 'repair') {
  try {
    const { producer } = require('../../common/kafka');
    kafkaProducer = producer;
    kafkaProducer.connect().catch(() => {});
  } catch (e) {}
}

if ('repair' === 'notification') {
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

const protoDefinition = loadProto('repair.proto');
const serviceDef = protoDefinition['repair']['RepairService'].service;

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
    
    if ('repair' === 'repair' && ['createRequest', 'transitionRequest', 'transitionRequestForClient'].includes(method) && res && kafkaProducer) {
      kafkaProducer.send({
        topic: 'repair-events',
        messages: [{ key: res.id, value: JSON.stringify({ eventId: require('crypto').randomUUID(), eventType: method === 'createRequest' ? 'RepairRequestCreated' : 'RepairStatusChanged', requestId: res.id, clientId: res.client_id, previousStatus: method === 'createRequest' ? null : args?.[0]?.previousStatus || null, newStatus: res.status, occurredAt: new Date().toISOString() }) }]
      }).catch(err => console.error('[repair.kafka] publish failed:', err.message));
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
  CreateRequest: async (call, callback) => {
    try {
      if (!process.env.INTERNAL_RPC_SECRET || call.metadata.get('x-internal-key')[0] !== process.env.INTERNAL_RPC_SECRET) return callback({ code: grpc.status.PERMISSION_DENIED, message: 'Internal RPC authentication required' });
      const x = call.request;
      const res = api.createRequest({ clientId: x.clientId, device: { id: x.deviceId, category_id: x.categoryId, category_name: x.categoryName, model: x.deviceModel }, description: x.description, priority: x.priority });
      if (kafkaProducer) await kafkaProducer.send({ topic: 'repair-events', messages: [{ key: res.id, value: JSON.stringify({ eventId: require('crypto').randomUUID(), eventType: 'RepairRequestCreated', requestId: res.id, clientId: res.client_id, previousStatus: null, newStatus: res.status, occurredAt: new Date().toISOString() }) }] });
      callback(null, { id: res.id, status: res.status, priority: res.priority, description: res.description, clientId: res.client_id, deviceId: res.device_id });
    } catch (err) { callback({ code: grpc.status.INTERNAL, message: err.message }); }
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
const port = Number(process.env['REPAIR_PORT'] || 4104);

server.bindAsync(`${host}:${port}`, grpc.ServerCredentials.createInsecure(), (err, boundPort) => {
  if (err) {
    console.error('������ ������� gRPC ������� repair:', err);
    process.exit(1);
  }
  console.log(`repair gRPC service running on ${host}:${boundPort}`);
});
