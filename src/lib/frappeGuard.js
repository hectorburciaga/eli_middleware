/**
 * Frappe request guard.
 *
 * ELI talks to each ERP with one API key, and that key may carry full
 * permissions. Frappe will not stop ELI from submitting, cancelling or
 * deleting documents, so this file is the only thing that does. Every
 * request to Frappe must pass checkFrappeRequest() before it is sent.
 *
 * Rules:
 *   - Only /api/resource/... endpoints. /api/method/... can run arbitrary
 *     server code (submit, cancel, rename, delete), so it is always refused.
 *   - GET: only doctypes ELI is allowed to read.
 *   - POST /api/resource/<Doctype>: create a draft, only for WRITE_DOCTYPES.
 *   - PUT /api/resource/<Doctype>/<name>: update a draft, only for
 *     WRITE_DOCTYPES. The caller must also re-read the document and refuse
 *     if it is no longer a draft (see updateRecord in tools/frappe.js).
 *   - Never DELETE or any other verb.
 *   - Never docstatus other than 0, anywhere in the body (child rows too).
 *   - Never run_method (executes document methods), amended_from (Amend)
 *     or workflow_state (workflow transitions).
 *
 * To let ELI draft another doctype, add it to WRITE_DOCTYPES. Keep the list
 * short and add doctypes one at a time.
 */

export const WRITE_DOCTYPES = new Set(['Quotation']);

const FORBIDDEN_KEYS = new Set(['run_method', 'amended_from', 'workflow_state']);
const RESOURCE_PATH  = /^\/api\/resource\/([^/?#]+)(?:\/([^/?#]+))?(?:\?([^#]*))?$/;

export class FrappeGuardError extends Error {
  constructor(message) {
    super(`Blocked by ELI guard: ${message}`);
    this.name = 'FrappeGuardError';
  }
}

// Returns the first problem found in a request body, or null.
function findForbiddenContent(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const problem = findForbiddenContent(item);
      if (problem) return problem;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'docstatus' && Number(child) !== 0) return `docstatus ${child} (only drafts, docstatus 0, are allowed)`;
      if (FORBIDDEN_KEYS.has(key)) return `field "${key}" is not allowed`;
      const problem = findForbiddenContent(child);
      if (problem) return problem;
    }
  }
  return null;
}

/**
 * Throws FrappeGuardError unless the request is allowed.
 * @param {{ method?: string, path: string, body?: object }} request
 * @param {Set<string>} readDoctypes  doctypes ELI may read
 */
export function checkFrappeRequest({ method = 'GET', path, body }, readDoctypes) {
  const verb  = String(method).toUpperCase();
  const match = RESOURCE_PATH.exec(path || '');
  if (!match) throw new FrappeGuardError(`only /api/resource/ endpoints are allowed (got ${path})`);

  let doctype, name;
  try {
    doctype = decodeURIComponent(match[1]);
    name    = match[2] !== undefined ? decodeURIComponent(match[2]) : undefined;
  } catch {
    throw new FrappeGuardError('malformed path');
  }

  const query = new URLSearchParams(match[3] || '');
  for (const key of query.keys()) {
    if (FORBIDDEN_KEYS.has(key)) throw new FrappeGuardError(`query parameter "${key}" is not allowed`);
  }

  if (verb === 'GET') {
    if (!readDoctypes.has(doctype) && !WRITE_DOCTYPES.has(doctype)) {
      throw new FrappeGuardError(`reading ${doctype} is not allowed`);
    }
    return;
  }

  if (verb !== 'POST' && verb !== 'PUT') throw new FrappeGuardError(`${verb} requests are not allowed`);
  if (!WRITE_DOCTYPES.has(doctype)) throw new FrappeGuardError(`writing ${doctype} is not allowed`);
  if (verb === 'POST' && name !== undefined) throw new FrappeGuardError('POST to a named document is not allowed');
  if (verb === 'PUT'  && name === undefined) throw new FrappeGuardError('PUT needs a document name');

  const problem = findForbiddenContent(body);
  if (problem) throw new FrappeGuardError(problem);
}
