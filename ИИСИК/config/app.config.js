'use strict';

/**
 * Базовая конфигурация приложений
 */
const path = require('path');

const ROOT = path.join(__dirname, '..');

module.exports = {
  gateway: {
    host: process.env.GATEWAY_HOST || '127.0.0.1',
    port: Number(process.env.GATEWAY_PORT || 4000),
    schemaPath: path.join(ROOT, 'contracts', 'schema.graphql'),
  },
  database: {
    // Отдельная файловая БД на каждый сервис: сервис пишет только в свою БД 
    dir: process.env.DB_DIR || path.join(ROOT, 'data'),
    files: {
      identity: 'identity.db',
      customer: 'customer.db',
      repair: 'repair.db',
      catalog: 'catalog.db',
      payment: 'payment.db',
      notification: 'notification.db',
      analytics: 'analytics.db',
    },
  },
  auth: { authPort: Number(process.env.AUTH_PORT || 4100) },
};
