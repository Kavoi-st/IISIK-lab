'use strict';

const grpc = require('@grpc/grpc-js');
const { loadProto } = require('../common/grpc');
const cache = require('../common/cache');

class RpcError extends Error {
  constructor(code, message) { super(message); this.name = 'RpcError'; this.code = code; }
}

const invoke = async (fn) => {
  try { return await fn(); }
  catch (e) {
    if (e instanceof RpcError) throw e;
    const message = e?.message || '������ ����������� �������';
    const code = /�� ������|�� ����������/i.test(message) ? 'NOT_FOUND'
      : /������|��������|������|��������|�����������|��������|����������|������|�����������|������|�������� ������/i.test(message) ? 'FAILED_PRECONDITION'
      : 'INVALID_ARGUMENT';
    throw new RpcError(code, message);
  }
};

const serviceConfigs = {
  identity: { port: 4101, pkg: 'identity', serviceName: 'IdentityService' },
  customer: { port: 4102, pkg: 'customer', serviceName: 'CustomerService' },
  catalog: { port: 4103, pkg: 'catalog', serviceName: 'CatalogService' },
  repair: { port: 4104, pkg: 'repair', serviceName: 'RepairService' },
  payment: { port: 4105, pkg: 'payment', serviceName: 'PaymentService' },
  notification: { port: 4106, pkg: 'notification', serviceName: 'NotificationService' },
  analytics: { port: 4107, pkg: 'analytics', serviceName: 'AnalyticsService' },
};

function createGrpcCaller(serviceName) {
  const cfg = serviceConfigs[serviceName];
  const protoDef = loadProto(serviceName + '.proto');
  const ServiceClass = protoDef[cfg.pkg][cfg.serviceName];
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env[serviceName.toUpperCase() + '_PORT'] || cfg.port);
  const client = new ServiceClass(host + ':' + port, grpc.credentials.createInsecure());

  return async function callService(method, ...args) {
    if (!process.env.INTERNAL_RPC_SECRET) throw new RpcError('FAILED_PRECONDITION', 'INTERNAL_RPC_SECRET is not configured');
    let lastError;
    if (typeof client.Invoke === 'function') {
      const metadata = new grpc.Metadata();
      metadata.set('x-internal-key', process.env.INTERNAL_RPC_SECRET);
      for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const started = Date.now();
        const payloadJson = JSON.stringify(args);
        const response = await new Promise((resolve, reject) => {
          client.Invoke({ method, payloadJson }, metadata, { deadline: Date.now() + Number(process.env.RPC_TIMEOUT_MS || 2000) }, (err, res) => {
            if (err) return reject(err);
            resolve(res);
          });
        });
        if (response && response.errorJson) {
          const errObj = JSON.parse(response.errorJson);
          throw new RpcError(errObj.code || 'INTERNAL_ERROR', errObj.message);
        }
        if (response && response.resultJson !== undefined) {
          console.info(`[rpc] ${serviceName}.${method} completed in ${Date.now() - started}ms`);
          return JSON.parse(response.resultJson);
        }
      } catch (err) {
        lastError = err;
        console.warn(`[rpc] ${serviceName}.${method} attempt ${attempt + 1} failed: ${err.message}`);
        if (err instanceof RpcError || ![grpc.status.UNAVAILABLE, grpc.status.DEADLINE_EXCEEDED].includes(err.code) || attempt === 1) break;
      }
      }
    }
    throw new RpcError(lastError?.code === grpc.status.DEADLINE_EXCEEDED ? 'DEADLINE_EXCEEDED' : 'UNAVAILABLE', `Service ${serviceName} is unavailable: ${lastError?.message || 'RPC failed'}`);
  };
}

const callIdentity = createGrpcCaller('identity');
const callCustomer = createGrpcCaller('customer');
const callCatalog = createGrpcCaller('catalog');
const callRepair = createGrpcCaller('repair');
const callPayment = createGrpcCaller('payment');
const callNotification = createGrpcCaller('notification');
const callAnalytics = createGrpcCaller('analytics');

class IdentityClient {
  async validateToken(token) {
    throw new RpcError('UNAUTHENTICATED', 'Token validation is performed by Auth Service');
  }
  async registerUser(input) {
    const created = await callIdentity('registerUser', input);
    await callCustomer('createClient', created.client);
    const user = await callIdentity('findUserById', created.id);
    return { user, token: created.id };
  }
  async login(input) { return callIdentity('login', input); }
  async assignRole(input) { return callIdentity('assignRole', input); }
  async me(userId) { return callIdentity('findUserById', userId); }
}

class CustomerClient {
  async getDeviceForClient(deviceId, clientId) {
    const owned = await callCustomer('getDeviceForClient', deviceId, clientId);
    if (!owned) throw new RpcError('NOT_FOUND', '���������� �� �������');
    const category = await callCustomer('findCategoryById', owned.category_id);
    return { ...owned, deviceId: owned.id, clientId: owned.client_id, categoryId: owned.category_id, categoryName: category?.name || null, deviceModel: owned.model, ownedByClient: true };
  }
  async getDevice(deviceId, clientId) {
    const row = await callCustomer('findDeviceById', deviceId);
    if (!row) throw new RpcError('NOT_FOUND', '���������� ' + deviceId + ' �� �������');
    const category = await callCustomer('findCategoryById', row.category_id);
    return { ...row, deviceId: row.id, clientId: row.client_id, categoryId: row.category_id, categoryName: category?.name || null, deviceModel: row.model, ownedByClient: !!clientId && row.client_id === clientId };
  }
  async listDevicesByClient(clientId) { return callCustomer('listDevicesByClient', clientId); }
  async findCategory(id) { return callCustomer('findCategoryById', id); }
  async findClient(id) { return callCustomer('findClientById', id); }
  async createClient(c) { return callCustomer('createClient', c); }
  async registerDevice(input) { return callCustomer('registerDevice', input); }
  async updateDevice(input) { return callCustomer('updateDevice', input); }
  async updateDeviceForClient(input, clientId) { return callCustomer('updateDeviceForClient', input, clientId); }
}

class CatalogClient {
  async getService(id) { const key=`catalog:service:${id}`; const hit=await cache.get(key); if(hit) return hit; const x = await callCatalog('findServiceById', id); if (!x) throw new RpcError('NOT_FOUND', '������ �� �������'); await cache.set(key,x); return x; }
  async getPart(id) { const key=`catalog:part:${id}`; const hit=await cache.get(key); if(hit) return hit; const x = await callCatalog('findPartById', id); if (!x) throw new RpcError('NOT_FOUND', '�������� �� �������'); await cache.set(key,x); return x; }
  async reservePart(id, quantity) { return callCatalog('reservePart', id, quantity); }
  async listServices(filter = {}, sort = 'NAME_ASC') { return callCatalog('listServices', filter, sort); }
  async listParts(filter = {}, sort = 'NAME_ASC') { return callCatalog('listParts', filter, sort); }
  async upsertService(input) { const row=await callCatalog('upsertService', input); await cache.del(`catalog:service:${row.id}`); return row; }
  async upsertPart(input) { const row=await callCatalog('upsertPart', input); await cache.del(`catalog:part:${row.id}`); return row; }
}

class RepairClient {
  async getAmountDue(id) {
    const o = await callRepair('findWorkOrder', id);
    if (!o) throw new RpcError('NOT_FOUND', '�����-����� �� ������');
    const r = await callRepair('findRequest', o.request_id);
    return { workOrderId: o.id, requestId: o.request_id, clientId: r?.client_id, totalAmount: o.total_amount, workOrderStatus: o.status };
  }
  async listRequestsByClient(id) { return callRepair('listRequestsByClient', id); }
  async findRequest(id) { return callRepair('findRequest', id); }
  async findRequestForClient(id, clientId) { return callRepair('findRequestForClient', id, clientId); }
  async findWorkOrderForClient(id, clientId) { return callRepair('findWorkOrderForClient', id, clientId); }
  async findWorkOrder(id) { return callRepair('findWorkOrder', id); }
  async findWorkOrderByRequest(id) { return callRepair('findWorkOrderByRequest', id); }
  async queue(filter, sort) { return callRepair('queue', filter, sort); }
  async serviceItems(id) { return callRepair('serviceItems', id); }
  async partItems(id) { return callRepair('partItems', id); }
  async createRequest(input) {
    if (!process.env.INTERNAL_RPC_SECRET) throw new RpcError('FAILED_PRECONDITION', 'INTERNAL_RPC_SECRET is not configured');
    const proto = loadProto('repair.proto').repair;
    const client = new proto.RepairService(`${process.env.HOST || '127.0.0.1'}:${Number(process.env.REPAIR_PORT || 4104)}`, grpc.credentials.createInsecure());
    const d = input.device || {};
    const metadata = new grpc.Metadata(); metadata.set('x-internal-key', process.env.INTERNAL_RPC_SECRET);
    return new Promise((resolve, reject) => client.CreateRequest({ clientId: input.clientId, deviceId: d.id || d.deviceId, categoryId: d.category_id || d.categoryId || '', categoryName: d.category_name || d.categoryName || '', deviceModel: d.model || d.deviceModel || '', description: input.description, priority: input.priority || 'NORMAL' }, metadata, { deadline: Date.now() + Number(process.env.RPC_TIMEOUT_MS || 2000) }, (err, res) => err ? reject(new RpcError(err.code === grpc.status.UNAVAILABLE ? 'UNAVAILABLE' : 'INTERNAL_ERROR', err.message)) : resolve({ id: res.id, status: res.status, priority: res.priority, description: res.description, client_id: res.clientId, device_id: res.deviceId })));
  }
  async transitionRequest(input) { return callRepair('transitionRequest', input); }
  async transitionRequestForClient(input, clientId) { return callRepair('transitionRequestForClient', input, clientId); }
  async validateWorkOrderForChanges(id) { return callRepair('validateWorkOrderForChanges', id); }
  async addService(input) { return callRepair('addService', input); }
  async addPart(input) { return callRepair('addPart', input); }
  async calculateTotal(id) { return callRepair('calculateTotal', id); }
  async completeWorkOrder(id) { return callRepair('completeWorkOrder', id); }
  async markPaymentReceived(id) { return callRepair('markPaymentReceived', id); }
}

class PaymentClient {
  async listPaymentsByWorkOrder(id) { return callPayment('listPaymentsByWorkOrder', id); }
  async registerPayment(input) {
    const payment = await callPayment('registerPayment', input);
    const paid = await callPayment('sumPaid', input.workOrderId);
    if (paid >= Number(input.totalAmount)) await callRepair('markPaymentReceived', input.workOrderId);
    return payment;
  }
}

class NotificationClient {
  async listNotificationsByClient(id) { return callNotification('listNotificationsByClient', id); }
  async listNotificationsByRequest(id) { return callNotification('listNotificationsByRequest', id); }
  async create(input) { return callNotification('create', input); }
}

class AnalyticsClient {
  async summary(from, to) { return callAnalytics('summary', from, to); }
}

module.exports = {
  RpcError,
  IdentityClient,
  CustomerClient,
  CatalogClient,
  RepairClient,
  PaymentClient,
  NotificationClient,
  AnalyticsClient
};
