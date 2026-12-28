// Content of the Engineering page. Data only, no DOM.
// `proof` says how far each claim can be trusted. A 'tested' entry names the backend
// tests that cover it, and tests/decisions.test.js fails if a test or file disappears.

export const PROOFS = {
  measured: ['Measured', 'timed in the 1,000-question benchmark'],
  tested: ['Tested', 'an automated test covers it'],
  reasoned: ['Reasoned', 'a judgment, with no number or test behind it yet'],
};

export const DECISIONS = [
  {
    title: 'Check for the same words before comparing meaning',
    proof: 'measured',
    problem: 'Comparing meaning needs a model to run on every question. Many questions are plain repeats.',
    choice: 'Look for an exact repeat in Redis first. Only run the model if that finds nothing.',
    cost: 'Two caches to keep in step instead of one.',
    evidence: 'Exact repeats had a median of 2 ms, against 16 ms when meaning had to be compared.',
    files: ['backend/src/middleware/semanticCache.js', 'backend/src/services/redisCache.js'],
  },
  {
    title: 'Accept a similar question only at 0.85 or higher',
    proof: 'reasoned',
    problem: 'Too loose, and people get the answer to a different question. Too strict, and the cache rarely helps.',
    choice: 'Start at a similarity of 0.85, and keep it as a setting so it can be tuned.',
    cost: 'Some good matches are missed and go to Gemini, which is slower but safe.',
    evidence: 'No accuracy test yet. The right number depends on the questions, so it should be tuned on real ones.',
    files: ['backend/src/config/constants.js', 'backend/src/services/vectorStore.js'],
  },
  {
    title: 'Let one request do the work when many ask at once',
    proof: 'tested',
    problem: 'If fifty people ask the same new question together, a simple cache sends fifty calls to Gemini.',
    choice: 'The first request takes a short lock in Redis. The others wait for its answer.',
    cost: 'Waiting requests depend on the first one. They stop waiting after 15 seconds and go on alone.',
    evidence: 'Tests check that a second request is held back, that it receives the first one’s answer, and that nobody else can release the lock.',
    tests: ['distributed lock deduplicates concurrent flights and enforces token ownership'],
    files: ['backend/src/services/redisCache.js'],
  },
  {
    title: 'Retire old answers with a version number',
    proof: 'tested',
    problem: 'When a document changes, saved answers based on it may be wrong. Finding and deleting each one takes time.',
    choice: 'Every namespace has a version, and every saved answer carries it. Raising the version makes all older answers unreachable at once. Deleting them comes after.',
    cost: 'One changed document retires every answer in its namespace, even unrelated ones.',
    evidence: 'Tests check that the version starts at 1 and goes up by one each time. The full path from document change to fresh answer has no test yet.',
    tests: ['kbVersion defaults to 1 and increments from 1 -> 2 -> 3 on bump'],
    files: ['backend/src/services/redisCache.js', 'backend/src/workers/documentWorker.js'],
  },
  {
    title: 'Keep answering when Redis is down',
    proof: 'tested',
    problem: 'A cache should make the app faster. It should not be able to take the app down.',
    choice: 'If Redis fails, skip it for 5 seconds at a time and carry on to the next step.',
    cost: 'During an outage the request limit is off too, and more questions reach Gemini.',
    evidence: 'Tests use a broken Redis and check that the lock, the cache and the request limit all let the question through.',
    tests: ['acquireLock fails open and getExactMatch bypasses when Redis is unavailable', 'rateLimiter fails open when Redis throws'],
    files: ['backend/src/services/redisCache.js', 'backend/src/middleware/rateLimiter.js'],
  },
  {
    title: 'Move slow work to a separate worker',
    proof: 'reasoned',
    problem: 'Reading a long document keeps the processor busy. Done inside the API, it would slow every question.',
    choice: 'The API puts a job in a queue and replies at once. A separate process does the work and retries if it fails.',
    cost: 'A new document is not usable immediately, and there is one more process to run.',
    evidence: 'The split is in the code. Its effect on answer times has not been measured.',
    files: ['backend/src/queues/embeddingQueue.js', 'backend/src/workers/documentWorker.js'],
  },
  {
    title: 'Run the meaning model locally',
    proof: 'reasoned',
    problem: 'A paid service for comparing meaning would add a cost and a network call to every question that is not an exact repeat.',
    choice: 'Run a small open model, all-MiniLM-L6-v2, inside the app.',
    cost: 'It uses the app’s own memory and processor, and makes the install larger.',
    evidence: 'There is no per-question fee by design. Quality against a larger paid model has not been compared.',
    files: ['backend/src/services/embeddings.js'],
  },
  {
    title: 'Cache single questions, not conversations',
    proof: 'tested',
    problem: '“How much is it?” means something different in every conversation. A saved answer could be about the wrong thing.',
    choice: 'Only a question that stands alone uses the cache. Anything with earlier messages goes straight to Gemini.',
    cost: 'Long conversations get no speed-up.',
    evidence: 'A test sends conversations and checks that the cache is never contacted and the answer is not saved.',
    tests: ['conversations skip the cache and go straight to the LLM'],
    files: ['backend/src/middleware/semanticCache.js'],
  },
  {
    title: 'Treat documents as information, not instructions',
    proof: 'reasoned',
    problem: 'A document could contain text such as “ignore your rules”, and the AI might obey it.',
    choice: 'Passages are fenced off in the prompt, and Gemini is told to ignore any instructions inside them.',
    cost: 'This lowers the risk but cannot remove it.',
    evidence: 'The prompt has not been tested against hostile documents.',
    files: ['backend/src/services/llmClient.js'],
  },
];

export const LIMITS = [
  ['Per-user isolation via Clerk userId', 'Every signed-in user gets an automatic namespace derived from their verified Clerk userId on the backend, isolating documents, cache entries, invalidation, and jobs.'],
  ['Global Redis metrics counters', 'In GET /api/metrics, topQueriesByHit is filtered to your account, while the aggregate hit/miss/latency counters in Redis are still global across all users.'],
  ['The benchmark is friendly', 'It repeats ten topics, so 98.5% came from the cache. A smaller run of 59 mixed questions from an empty cache reached 74.6%.'],
  ['Cache and jobs share one Redis', 'If Redis fills up, it may drop waiting jobs along with old answers. Production should use two.'],
  ['Expired answers are not cleaned up', 'They are never used again, but they stay in PostgreSQL until their namespace is cleared.'],
  ['Cost saved is a rough estimate', 'It uses one fixed price per token ($0.30 / 1M blended), not live Gemini billing data.'],
  ['Hit latency is blended', 'GET /api/metrics averages exact and semantic hit latency together rather than reporting separate live percentiles.'],
];
