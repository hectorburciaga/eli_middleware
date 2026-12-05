import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  proposeWrite, ProposalError, executeApprovedWrite, ExecuteError,
  hasServiceKey, isLoopback, erpLink,
} from '../src/lib/erpWrites.js';
import { FrappeGuardError } from '../src/lib/frappeGuard.js';

const erpConnections = [{ id: 'conn_iaarq', label: 'IAARQ' }];
const input = (o = {}) => ({
  connection_id: 'conn_iaarq',
  doctype:       'Quotation',
  action:        'create',
  payload:       { quotation_to: 'Customer', party_name: 'ACME', items: [{ item_code: 'X', qty: 1, rate: 10 }] },
  summary:       'Quotation for ACME, 1 × X, total 10',
  ...o,
});

// ── proposeWrite ──────────────────────────────────────────────────────────────

test('propose: a valid draft is stored as a pending write', async () => {
  const saved = [];
  const r = await proposeWrite(input(), { erpConnections, createPendingWrite: async (d) => { saved.push(d); return { id: 'pw1', ...d }; } });
  assert.equal(r.id, 'pw1');
  assert.deepEqual(saved, [{
    connectionId: 'conn_iaarq', doctype: 'Quotation', action: 'create', targetName: undefined,
    payload: input().payload, summary: 'Quotation for ACME, 1 × X, total 10',
  }]);
});

test('propose: refused before anything is stored', async () => {
  const saved = [];
  const deps = { erpConnections, createPendingWrite: async (d) => { saved.push(d); return d; } };
  const refused = (o) => assert.rejects(proposeWrite(input(o), deps), ProposalError);
  await refused({ connection_id: 'conn_other' });
  await refused({ doctype: 'Sales Invoice' });
  await refused({ action: 'delete' });
  await refused({ action: 'update' });                                    // no target_name
  await refused({ payload: { ...input().payload, docstatus: 1 } });       // submit
  await refused({ payload: { items: [{ item_code: 'X', docstatus: 2 }] } });
  await refused({ payload: { amended_from: 'SAL-QTN-1' } });              // amend
  await refused({ payload: [] });
  await refused({ summary: '  ' });
  assert.equal(saved.length, 0);
});

test('propose: update keeps the target name', async () => {
  let saved;
  await proposeWrite(input({ action: 'update', target_name: 'SAL-QTN-9', payload: { valid_till: '2027-01-31' } }),
    { erpConnections, createPendingWrite: async (d) => (saved = d) });
  assert.equal(saved.targetName, 'SAL-QTN-9');
});

// ── executeApprovedWrite ──────────────────────────────────────────────────────

const stored = (o = {}) => ({
  id: 'pw1', status: 'executing', connectionId: 'conn_iaarq', doctype: 'Quotation',
  action: 'create', targetName: null, payload: { party_name: 'ACME' }, ...o,
});

function fakes(write, { createRecord, updateRecord } = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      getPendingWrite: async (id) => (id === write?.id ? write : null),
      getConnection:   async () => ({ config: { url: 'https://erp.example.com/' } }),
      createRecord: createRecord || (async (...a) => { calls.push(['create', ...a]); return { data: { name: 'SAL-QTN-0001', docstatus: 0 } }; }),
      updateRecord: updateRecord || (async (...a) => { calls.push(['update', ...a]); return { data: { name: a[2], docstatus: 0 } }; }),
    },
  };
}

test('execute: an approved create writes the stored payload and returns the ERP link', async () => {
  const { calls, deps } = fakes(stored());
  const r = await executeApprovedWrite('pw1', deps);
  assert.deepEqual(calls, [['create', 'conn_iaarq', 'Quotation', { party_name: 'ACME' }]]);
  assert.deepEqual(r, { name: 'SAL-QTN-0001', docstatus: 0, doctype: 'Quotation', url: 'https://erp.example.com/app/quotation/SAL-QTN-0001' });
});

test('execute: an approved update targets the stored document', async () => {
  const { calls, deps } = fakes(stored({ action: 'update', targetName: 'SAL-QTN-9', payload: { valid_till: '2027-01-31' } }));
  await executeApprovedWrite('pw1', deps);
  assert.deepEqual(calls, [['update', 'conn_iaarq', 'Quotation', 'SAL-QTN-9', { valid_till: '2027-01-31' }]]);
});

test('execute: refuses anything the backend has not approved', async () => {
  for (const status of ['pending', 'executed', 'failed', 'rejected']) {
    const { calls, deps } = fakes(stored({ status }));
    await assert.rejects(executeApprovedWrite('pw1', deps), (e) => e instanceof ExecuteError && e.status === 409);
    assert.equal(calls.length, 0, status);
  }
  const { calls, deps } = fakes(stored());
  await assert.rejects(executeApprovedWrite('other', deps), (e) => e.status === 404);
  await assert.rejects(executeApprovedWrite(undefined, deps), (e) => e.status === 400);
  assert.equal(calls.length, 0);
});

test('execute: guard refusals are 422, ERP errors are 502', async () => {
  const guard = fakes(stored(), { createRecord: async () => { throw new FrappeGuardError('writing X is not allowed'); } });
  await assert.rejects(executeApprovedWrite('pw1', guard.deps), (e) => e.status === 422 && /not allowed/.test(e.message));
  const erp = fakes(stored(), { createRecord: async () => { throw new Error('Frappe error 417'); } });
  await assert.rejects(executeApprovedWrite('pw1', erp.deps), (e) => e.status === 502 && e.message === 'Frappe error 417');
});

// ── Service key, loopback, links ──────────────────────────────────────────────

test('service key check', () => {
  assert.equal(hasServiceKey('k', 'k'), true);
  assert.equal(hasServiceKey('x', 'k'), false);
  assert.equal(hasServiceKey('', 'k'), false);
  assert.equal(hasServiceKey(undefined, 'k'), false);
  assert.equal(hasServiceKey('k', undefined), false);   // no key configured → refuse all
  assert.equal(hasServiceKey('k', ''), false);
});

test('loopback check', () => {
  for (const a of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopback(a), true);
  for (const a of ['192.168.25.80', '::ffff:192.168.25.80', undefined]) assert.equal(isLoopback(a), false);
});

test('ERP links', () => {
  assert.equal(erpLink('https://erp.x.com', 'Sales Order', 'SO-1'), 'https://erp.x.com/app/sales-order/SO-1');
  assert.equal(erpLink(undefined, 'Quotation', 'Q-1'), null);
  assert.equal(erpLink('https://erp.x.com', 'Quotation', undefined), null);
});

// ── /internal/execute-write route ─────────────────────────────────────────────

test('route: refuses requests without the service key', async () => {
  process.env.ELI_SERVICE_KEY = 'route-test-key';
  const { default: internal } = await import('../src/routes/internal.js');
  const app = express().use(express.json()).use('/internal', internal);
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}/internal/execute-write`;
  try {
    const post = (headers) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"id":"pw1"}' });
    assert.equal((await post({})).status, 401);
    assert.equal((await post({ 'X-ELI-Service-Key': 'wrong' })).status, 401);
  } finally {
    server.close();
  }
});
