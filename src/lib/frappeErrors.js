// Turns a Frappe error response into a readable message.
// Frappe puts the human-readable reason in `_server_messages` (a JSON string
// holding an array of JSON strings, each with a `message`), and the Python
// exception in `exception` (e.g. "frappe.exceptions.LinkValidationError: ...").

const stripHtml = (s) => String(s).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

function serverMessages(raw) {
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(list)) return [];
    return list.map((m) => {
      try {
        const parsed = typeof m === 'string' ? JSON.parse(m) : m;
        return parsed?.message ?? m;
      } catch {
        return m;
      }
    }).map(stripHtml).filter(Boolean);
  } catch {
    return [];
  }
}

export function frappeErrorMessage(body, status) {
  const msgs = serverMessages(body?._server_messages);
  if (msgs.length) return `Frappe error ${status}: ${msgs.join(' | ')}`;
  if (body?.exception) return `Frappe error ${status}: ${stripHtml(String(body.exception).replace(/^[\w.]+Error:\s*/, ''))}`;
  if (typeof body?.message === 'string' && body.message) return `Frappe error ${status}: ${stripHtml(body.message)}`;
  if (body?.exc_type) return `Frappe error ${status}: ${body.exc_type}`;
  return `Frappe error ${status}`;
}
