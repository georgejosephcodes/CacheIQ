// src/queues/bullBoard.js
// Bull Board admin dashboard mounted at /admin/queues for inspecting
// pending, active, completed, and failed BullMQ jobs.

import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { allQueues } from './embeddingQueue.js';

const serverAdapter = new ExpressAdapter();
serverAdapter.setBasePath('/admin/queues');

createBullBoard({
  queues: allQueues.map((queue) => new BullMQAdapter(queue)),
  serverAdapter,
});

export const bullBoardRouter = serverAdapter.getRouter();

