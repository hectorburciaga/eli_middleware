import { Router } from 'express';
import * as backend from '../lib/backendClient.js';
import { createRecord, updateRecord } from '../tools/frappe.js';
import { executeApprovedWrite, hasServiceKey, isLoopback, ExecuteError } from '../lib/erpWrites.js';

const router = Router();

/**
 * POST /internal/execute-write   Body: { id }
 *
 * Called only by the backend, after the human approves a pending write.
 * Requires a request from this machine and the X-ELI-Service-Key header.
 * Everything except the id is re-read from the backend.
 */
router.post('/execute-write', async (req, res) => {
  if (!isLoopback(req.socket.remoteAddress)) return res.status(403).json({ error: 'Local requests only' });
  if (!hasServiceKey(req.get('X-ELI-Service-Key'))) return res.status(401).json({ error: 'Invalid service key' });

  try {
    const result = await executeApprovedWrite(req.body?.id, {
      getPendingWrite: backend.getPendingWrite,
      getConnection:   backend.getConnection,
      createRecord,
      updateRecord,
    });
    console.log(`[execute-write] ${req.body.id} → ${result.doctype} ${result.name} (docstatus ${result.docstatus})`);
    res.json(result);
  } catch (err) {
    const status = err instanceof ExecuteError ? err.status : 500;
    console.warn(`[execute-write] ${req.body?.id} failed (${status}): ${err.message}`);
    res.status(status).json({ error: err.message });
  }
});

export default router;
