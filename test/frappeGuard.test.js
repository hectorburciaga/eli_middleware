import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFrappeRequest, FrappeGuardError, WRITE_DOCTYPES } from '../src/lib/frappeGuard.js';
import { READ_DOCTYPES } from '../src/tools/frappe.js';

const allowed = (req) => assert.doesNotThrow(() => checkFrappeRequest(req, READ_DOCTYPES));
const blocked = (req) => assert.throws(() => checkFrappeRequest(req, READ_DOCTYPES), FrappeGuardError);

const QUOTATION = '/api/resource/Quotation';
const draft     = { party_name: 'ACME', items: [{ item_code: 'X', qty: 1 }] };

test('Quotation is the only writable doctype for now', () => {
  assert.deepEqual([...WRITE_DOCTYPES], ['Quotation']);
});

test('reads: registry doctypes allowed, others refused', () => {
  allowed({ path: '/api/resource/Sales%20Order?fields=%5B%22name%22%5D&limit=20' });
  allowed({ method: 'get', path: '/api/resource/Payment%20Entry' });
  allowed({ path: `${QUOTATION}/SAL-QTN-0001` });
  blocked({ path: '/api/resource/User' });
  blocked({ path: '/api/resource/Salary%20Slip?limit=500' });
});

test('/api/method is always refused', () => {
  blocked({ path: '/api/method/frappe.auth.get_logged_user' });
  blocked({ method: 'POST', path: '/api/method/frappe.client.submit', body: draft });
  blocked({ method: 'POST', path: '/api/method/frappe.client.delete' });
});

test('drafts: create and update allowed on Quotation', () => {
  allowed({ method: 'POST', path: QUOTATION, body: draft });
  allowed({ method: 'POST', path: QUOTATION, body: { ...draft, docstatus: 0 } });
  allowed({ method: 'PUT', path: `${QUOTATION}/SAL-QTN-0001`, body: { valid_till: '2027-01-31' } });
});

test('submit and cancel refused, including inside child rows', () => {
  blocked({ method: 'PUT',  path: `${QUOTATION}/SAL-QTN-0001`, body: { docstatus: 1 } });
  blocked({ method: 'PUT',  path: `${QUOTATION}/SAL-QTN-0001`, body: { docstatus: '2' } });
  blocked({ method: 'POST', path: QUOTATION, body: { ...draft, docstatus: 1 } });
  blocked({ method: 'POST', path: QUOTATION, body: { items: [{ item_code: 'X', docstatus: 1 }] } });
});

test('delete and other verbs refused', () => {
  blocked({ method: 'DELETE', path: `${QUOTATION}/SAL-QTN-0001` });
  blocked({ method: 'PATCH',  path: `${QUOTATION}/SAL-QTN-0001`, body: {} });
});

test('writes outside the allowlist refused', () => {
  blocked({ method: 'POST', path: '/api/resource/Sales%20Invoice', body: draft });
  blocked({ method: 'PUT',  path: '/api/resource/Sales%20Order/SO-0001', body: { status: 'Closed' } });
});

test('run_method, amend and workflow transitions refused', () => {
  blocked({ path: `${QUOTATION}/SAL-QTN-0001?run_method=submit` });
  blocked({ method: 'POST', path: `${QUOTATION}/SAL-QTN-0001`, body: { run_method: 'cancel' } });
  blocked({ method: 'POST', path: QUOTATION, body: { ...draft, amended_from: 'SAL-QTN-0001' } });
  blocked({ method: 'PUT',  path: `${QUOTATION}/SAL-QTN-0001`, body: { workflow_state: 'Approved' } });
});

test('malformed or tricky paths refused', () => {
  blocked({ path: '/api/resource/' });
  blocked({ path: '/api/resource/Quotation/SAL-QTN-0001/extra' });
  blocked({ path: '/api/resource/%E0%A4%A' });
  blocked({ path: '/api/v2/document/Quotation' });
  blocked({ path: '/api/v2/mcp' });
  blocked({ method: 'PUT', path: QUOTATION, body: { valid_till: '2027-01-31' } });
});
