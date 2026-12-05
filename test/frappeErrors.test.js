import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frappeErrorMessage } from '../src/lib/frappeErrors.js';

test('uses _server_messages first, without HTML', () => {
  const body = {
    exc_type: 'LinkValidationError',
    exception: 'frappe.exceptions.LinkValidationError: Could not find Party: X',
    _server_messages: JSON.stringify([JSON.stringify({ message: 'Could not find <strong>Customer</strong>: David Probert' })]),
  };
  assert.equal(frappeErrorMessage(body, 417), 'Frappe error 417: Could not find Customer: David Probert');
});

test('joins several server messages', () => {
  const body = { _server_messages: JSON.stringify([JSON.stringify({ message: 'A' }), JSON.stringify({ message: 'B' })]) };
  assert.equal(frappeErrorMessage(body, 417), 'Frappe error 417: A | B');
});

test('falls back to exception, message, exc_type, then status', () => {
  assert.equal(frappeErrorMessage({ exception: 'frappe.exceptions.ValidationError: Valid till is required' }, 417),
    'Frappe error 417: Valid till is required');
  assert.equal(frappeErrorMessage({ message: 'Not permitted' }, 403), 'Frappe error 403: Not permitted');
  assert.equal(frappeErrorMessage({ exc_type: 'MandatoryError' }, 417), 'Frappe error 417: MandatoryError');
  assert.equal(frappeErrorMessage({}, 500), 'Frappe error 500');
  assert.equal(frappeErrorMessage({ _server_messages: 'not json' }, 417), 'Frappe error 417');
});
