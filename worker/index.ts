// Preserve vinext named Worker entrypoint exports (VinextCachedResponse / VinextUncachedResponse)
export * from 'vinext/server/fetch-handler';
import vinextHandler from 'vinext/server/fetch-handler';

interface WorkerFetchHandler {
  fetch: (request: Request, env: Record<string, unknown>, ctx: unknown) => Promise<Response>;
}

interface WorkerScheduledController {
  cron: string;
  scheduledTime?: number;
}

interface WorkerExecutionContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

const workerEntrypoint = {
  async fetch(
    request: Request,
    env: Record<string, unknown>,
    ctx: WorkerExecutionContext
  ): Promise<Response> {
    return (vinextHandler as WorkerFetchHandler).fetch(request, env, ctx);
  },

  async scheduled(
    controller: WorkerScheduledController,
    env: Record<string, unknown>,
    ctx: WorkerExecutionContext
  ): Promise<void> {
    // Mirror string Worker bindings/secrets into process.env before importing app modules.
    for (const [key, value] of Object.entries(env || {})) {
      if (typeof value === 'string' && !process.env[key]) {
        process.env[key] = value;
      }
    }

    ctx.waitUntil(
      (async () => {
        try {
          const { runScheduledDailyWinsDigests } = await import(
            '@/lib/services/automation/dailyWinsDigest'
          );
          const summary = await runScheduledDailyWinsDigests({
            now: new Date(controller.scheduledTime || Date.now()),
          });
          console.log(
            '[cron:daily-wins-digest]',
            JSON.stringify({ cron: controller.cron, ...summary })
          );
        } catch (err) {
          console.error(
            '[cron:daily-wins-digest] failed',
            err instanceof Error ? err.message : String(err)
          );
        }
      })()
    );
  },
};

export default workerEntrypoint;
