'use strict';
const assert = require('assert');
const base = process.env.GATEWAY_URL || 'http://127.0.0.1:4000/graphql';
async function gql(query, token) {
  const response = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ query }) });
  return response.json();
}
async function main() {
  let r = await gql('mutation { login(login:"ivan.petrov",password:"demo"){ token user { id role } } }');
  assert.ifError(r.errors?.[0]);
  const token = r.data.login.token;
  assert(token && r.data.login.user.id === 'u-client-1');

  r = await gql('{ myDevices { id clientId } }', token);
  assert.ifError(r.errors?.[0]); assert(r.data.myDevices.length > 0);
  r = await gql('{ myDevices { id } }');
  assert.equal(r.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
  r = await gql('{ repairQueue { id } }', token);
  assert.equal(r.errors?.[0]?.extensions?.code, 'FORBIDDEN');
  r = await gql('{ device(id:"d-4") { id } }', token);
  assert.equal(r.errors?.[0]?.extensions?.code, 'NOT_FOUND');
  r = await gql('mutation { logout }', token);
  assert.ifError(r.errors?.[0]);
  r = await gql('{ myDevices { id } }', token);
  assert.equal(r.errors?.[0]?.extensions?.code, 'UNAUTHENTICATED');
  console.log('JWT → Redis → GraphQL E2E passed.');
}
main().catch(err => { console.error(err); process.exitCode = 1; });
