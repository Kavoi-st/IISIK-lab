'use strict';
const grpc = require('@grpc/grpc-js');
const { loadProto } = require('../../common/grpc');
const api = require('./api');
let kafkaProducer = null;

if ('notification' === 'repair') {
  try {
    const { producer } = require('../../common/kafka');
    kafkaProducer = producer;
    kafkaProducer.connect().catch(() => {});
  } catch (e) {}
}

if ('notification' === 'notification') {
  try {
    const { consumer } = require('../../common/kafka');
    const kafkaConsumer = consumer('notification-group');
    kafkaConsumer.connect().then(async () => {
      await kafkaConsumer.subscribe({ topic: 'repair-events', fromBeginning: false });
      await kafkaConsumer.run({
        eachMessage: async ({ message }) => {
          const data = JSON.parse(message.value.toString());
          if (!data.eventId || !data.clientId) throw new Error('Invalid repair event');
          api.create({ eventId: data.eventId, clientId: data.clientId, requestId: data.requestId || null, eventType: data.eventType, title: `Ремонт ${data.requestId}`, body: `Статус заявки: ${data.newStatus}` });
          console.log(`[notification.kafka] processed ${data.eventId}`);
        }
      });
    }).catch(err => console.error('[notification.kafka] consumer startup failed:', err.message));
  } catch (e) {}
}

const protoDefinition = loadProto('notification.proto');
const serviceDef = protoDefinition['notification']['NotificationService'].service;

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
    
    if ('notification' === 'repair' && ['createRequest', 'transitionRequest', 'transitionRequestForClient'].includes(method) && res && kafkaProducer) {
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
  SendNotification: async (call, callback) => {
    try {
      if (!process.env.INTERNAL_RPC_SECRET || call.metadata.get('x-internal-key')[0] !== process.env.INTERNAL_RPC_SECRET) return callback({ code: grpc.status.PERMISSION_DENIED, message: 'Internal RPC authentication required' });
      api.create({ clientId: call.request.userId, requestId: null, eventType: 'DIRECT', title: 'Уведомление', body: call.request.message });
      callback(null, { success: true });
    } catch (err) { callback({ code: grpc.status.INVALID_ARGUMENT, message: err.message }); }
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
const port = Number(process.env['NOTIFICATION_PORT'] || 4106);

server.bindAsync(`${host}:${port}`, grpc.ServerCredentials.createInsecure(), (err, boundPort) => {
  if (err) {
    console.error('������ ������� gRPC ������� notification:', err);
    process.exit(1);
  }
  console.log(`notification gRPC service running on ${host}:${boundPort}`);
});
