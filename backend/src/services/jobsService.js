// src/services/jobsService.js
// Read model for the Jobs page: counts per queue, the most recent jobs, and retry.
// Queues are passed in so tests can use plain objects.

const STATES = ['active', 'waiting', 'delayed', 'failed', 'completed'];
const RECENT_LIMIT = 20;

// Only what the page shows. Job data can hold whole documents, so it never leaves here.
function describe(job, queue, state) {
  const { source, namespace, pairs } = job.data ?? {};
  return {
    id: job.id,
    queue,
    state,
    source: source ?? null,
    namespace: namespace ?? null,
    pairCount: pairs?.length ?? null,
    addedAt: job.timestamp,
    tookMs: job.finishedOn && job.processedOn ? job.finishedOn - job.processedOn : null,
    error: state === 'failed' ? job.failedReason ?? null : null,
  };
}

export async function listJobs(queues, namespace = null) {
  const scanLimit = namespace ? 200 : RECENT_LIMIT;
  const perQueue = await Promise.all(queues.map(async (queue) => {
    const [globalCounts, ...lists] = await Promise.all([
      namespace ? Promise.resolve(null) : queue.getJobCounts(...STATES),
      ...STATES.map((state) => queue.getJobs([state], 0, scanLimit - 1)),
    ]);

    const scopedCounts = Object.fromEntries(STATES.map((s) => [s, 0]));
    // BullMQ returns undefined for a job removed between listing and reading it.
    const jobs = lists.flatMap((list, i) => {
      const state = STATES[i];
      const matched = list.filter(Boolean).filter((job) => !namespace || job.data?.namespace === namespace);
      scopedCounts[state] = matched.length;
      return matched.map((job) => describe(job, queue.name, state));
    });

    return {
      name: queue.name,
      counts: namespace ? scopedCounts : globalCounts,
      jobs,
    };
  }));

  return {
    queues: perQueue.map(({ name, counts }) => ({ name, counts })),
    jobs: perQueue.flatMap((q) => q.jobs).sort((a, b) => b.addedAt - a.addedAt).slice(0, RECENT_LIMIT),
  };
}

/** Returns 'retried', 'not_found' or 'not_failed'. */
export async function retryJob(queues, queueName, id, namespace = null) {
  const job = await queues.find((q) => q.name === queueName)?.getJob(id);
  if (!job) return 'not_found';
  if (namespace && job.data?.namespace !== namespace) return 'not_found';
  if (!(await job.isFailed())) return 'not_failed';
  await job.retry();
  return 'retried';
}
