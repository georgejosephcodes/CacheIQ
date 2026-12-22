// src/services/documentList.js
// Merges stored documents with upload jobs that have not produced any rows yet,
// so the Admin page also shows documents that are still being read or have failed.

function fromJob(job, status) {
  return {
    id: job.id,
    source: job.data.source,
    namespace: job.data.namespace,
    passages: job.data.chunks?.length ?? 0,
    addedAt: new Date(job.timestamp).toISOString(),
    status,
    error: status === 'failed' ? job.failedReason ?? null : null,
  };
}

/**
 * @param {Array<object>} stored - rows from listDocuments()
 * @param {Array<object>} pending - waiting, active and delayed embed-document jobs
 * @param {Array<object>} failed - failed embed-document jobs
 */
export function mergeDocuments(stored, pending, failed) {
  const byId = new Map();
  // Stored rows go last: if a document is in the database, it is ready, whatever its job says.
  // BullMQ returns undefined for a job removed between listing and reading it.
  for (const job of failed.filter(Boolean)) byId.set(job.id, fromJob(job, 'failed'));
  for (const job of pending.filter(Boolean)) byId.set(job.id, fromJob(job, 'reading'));
  for (const doc of stored) byId.set(doc.id, { ...doc, status: 'ready', error: null });
  return [...byId.values()].sort((a, b) => new Date(b.addedAt) - new Date(a.addedAt));
}
