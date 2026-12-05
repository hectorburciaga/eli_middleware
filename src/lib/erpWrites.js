/**
 * ERP writes: proposing (assistant) and executing (after human approval).
 *
 * Flow:
 *   1. The model calls propose_write → proposeWrite() checks it against the
 *      Frappe guard and stores it in the backend as a pending write.
 *   2. The human approves it in ELI → the backend calls POST /internal/execute-write.
 *   3. executeApprovedWrite() re-reads the write from the backend, confirms the
 *      backend has it as approved ('executing'), and only then writes it to the
 *      ERP through the guarded Frappe client. It never trusts the request body.
 *
 * Dependencies are passed in so tests can replace the backend and Frappe.
 */
import { createHash, timingSafeEqual } from 'crypto';
import { checkFrappeRequest, WRITE_DOCTYPES, FrappeGuardError } from './frappeGuard.js';
import { READ_DOCTYPES } from '../tools/frappe.js';

export class ProposalError extends Error {}
export class ExecuteError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

const resourcePath = (doctype, name) =>
  `/api/resource/${encodeURIComponent(doctype)}${name ? '/' + encodeURIComponent(name) : ''}`;

/** Link to the document in the Frappe desk, e.g. https://erp.x.com/app/quotation/SAL-QTN-0001 */
export const erpLink = (baseUrl, doctype, name) =>
  baseUrl && name
    ? `${baseUrl.replace(/\/+$/, '')}/app/${doctype.toLowerCase().replace(/ /g, '-')}/${encodeURIComponent(name)}`
    : null;

// ── Propose (called from the propose_write tool) ──────────────────────────────
/**
 * @param input  tool input: { connection_id, doctype, action, target_name?, payload, summary }
 * @param deps   { erpConnections: [{id,label}], createPendingWrite: (data) => Promise<object> }
 */
export async function proposeWrite(input, { erpConnections, createPendingWrite }) {
  const { connection_id, doctype, action, target_name, payload, summary } = input || {};

  if (!erpConnections.some(c => c.id === connection_id)) {
    throw new ProposalError(`Unknown ERP connection "${connection_id}". Use one of: ${erpConnections.map(c => c.id).join(', ')}`);
  }
  if (!WRITE_DOCTYPES.has(doctype)) {
    throw new ProposalError(`ELI can only draft: ${[...WRITE_DOCTYPES].join(', ')}`);
  }
  if (!['create', 'update'].includes(action)) throw new ProposalError("action must be 'create' or 'update'");
  if (action === 'update' && !target_name) throw new ProposalError('target_name is required for update');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new ProposalError('payload must be an object');
  if (!summary?.trim()) throw new ProposalError('summary is required');

  // Same check the executor will run, so the model learns now if it isn't allowed.
  try {
    checkFrappeRequest({
      method: action === 'create' ? 'POST' : 'PUT',
      path:   resourcePath(doctype, action === 'update' ? target_name : undefined),
      body:   payload,
    }, READ_DOCTYPES);
  } catch (err) {
    if (err instanceof FrappeGuardError) throw new ProposalError(err.message);
    throw err;
  }

  return createPendingWrite({
    connectionId: connection_id,
    doctype,
    action,
    targetName:   action === 'update' ? target_name : undefined,
    payload,
    summary:      summary.trim(),
  });
}

// ── Execute (called by the backend after the human approves) ──────────────────
/** True if the request carries the right service key. Refuses all if the key is not set. */
export function hasServiceKey(provided, expected = process.env.ELI_SERVICE_KEY) {
  if (!expected || typeof provided !== 'string' || !provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export const isLoopback = (addr) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr);

/**
 * @param id    pending write id (the only thing taken from the request)
 * @param deps  { getPendingWrite, getConnection, createRecord, updateRecord }
 * @returns     { name, docstatus, doctype, url }
 */
export async function executeApprovedWrite(id, { getPendingWrite, getConnection, createRecord, updateRecord }) {
  if (!id || typeof id !== 'string') throw new ExecuteError('id is required', 400);

  let write;
  try {
    write = await getPendingWrite(id);
  } catch (err) {
    throw new ExecuteError(`Could not load pending write ${id}: ${err.message}`, 404);
  }
  if (!write) throw new ExecuteError(`Pending write ${id} not found`, 404);
  if (write.status !== 'executing') {
    throw new ExecuteError(`Pending write ${id} is ${write.status}, not approved for execution`, 409);
  }

  let result;
  try {
    result = write.action === 'create'
      ? await createRecord(write.connectionId, write.doctype, write.payload)
      : write.action === 'update'
        ? await updateRecord(write.connectionId, write.doctype, write.targetName, write.payload)
        : (() => { throw new ExecuteError(`Unknown action ${write.action}`, 400); })();
  } catch (err) {
    if (err instanceof ExecuteError) throw err;
    if (err instanceof FrappeGuardError) throw new ExecuteError(err.message, 422);
    throw new ExecuteError(err.message, 502);
  }

  const doc  = result?.data || {};
  const conn = await getConnection(write.connectionId).catch(() => null);
  return {
    name:      doc.name ?? null,
    docstatus: doc.docstatus ?? null,
    doctype:   write.doctype,
    url:       erpLink(conn?.config?.url, write.doctype, doc.name),
  };
}
