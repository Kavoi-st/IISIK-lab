'use strict';
const { createClient } = require('redis');

const client = createClient({ url: process.env.REDIS_URL || 'redis://127.0.0.1:6379', disableOfflineQueue: true, socket: { reconnectStrategy: retries => retries > 0 ? false : 100 } });
client.on('error', error => console.error(`[cache] ${error.message}`));
const ready = client.connect().catch(error => { console.error(`[cache] connection failed: ${error.message}`); return null; });

async function get(key) {
  await ready;
  if (!client.isReady) return null;
  try { const value = await client.get(key); return value ? JSON.parse(value) : null; }
  catch (error) { console.error(`[cache] read failed: ${error.message}`); return null; }
}
async function set(key, value, seconds = 60) {
  await ready;
  if (!client.isReady) return;
  try { await client.set(key, JSON.stringify(value), { EX: seconds }); }
  catch (error) { console.error(`[cache] write failed: ${error.message}`); }
}
async function del(key) {
  await ready;
  if (!client.isReady) return;
  try { await client.del(key); }
  catch (error) { console.error(`[cache] delete failed: ${error.message}`); }
}
module.exports = { get, set, del };
