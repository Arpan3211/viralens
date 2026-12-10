import { log } from '../logger.ts';

/**
 * Ingestion is serial on purpose. Embedding is CPU-bound and single-threaded
 * here, so running four uploads at once makes all four slower and makes progress
 * harder to report. A real deployment swaps this for a durable queue (SQS,
 * BullMQ) and a worker process; the interface below is what that swap has to
 * satisfy.
 */
class IngestQueue {
  private tail: Promise<void> = Promise.resolve();
  private waiting = 0;

  enqueue(label: string, job: () => Promise<void>): Promise<void> {
    this.waiting++;
    const run = this.tail.then(async () => {
      try {
        await job();
      } catch (err) {
        log.error('queued job failed', { label, message: (err as Error).message });
      } finally {
        this.waiting--;
      }
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  get depth(): number {
    return this.waiting;
  }

  /** Tests only: wait for the queue to go quiet. */
  async drain(): Promise<void> {
    await this.tail;
  }
}

export const ingestQueue = new IngestQueue();
