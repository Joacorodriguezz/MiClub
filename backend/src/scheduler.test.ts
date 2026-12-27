import { describe, expect, it, vi } from 'vitest';
import { readIntervalSeconds, runSchedule } from './scheduler';

describe('reconciliación programada', () => {
  it('toma el intervalo del entorno y rechaza valores sin sentido', () => {
    expect(readIntervalSeconds({})).toBe(900);
    expect(readIntervalSeconds({ JOBS_INTERVAL_SECONDS: '60' })).toBe(60);
    for (const bad of ['0', '5', 'x', '1.5', '999999']) {
      expect(() => readIntervalSeconds({ JOBS_INTERVAL_SECONDS: bad })).toThrow(/JOBS_INTERVAL_SECONDS/);
    }
  });

  it('no superpone corridas, sigue después de un error y se detiene al pedirlo', async () => {
    const controller = new AbortController();
    let running = 0;
    let runs = 0;
    const run = vi.fn(async () => {
      expect(running).toBe(0);
      running += 1;
      runs += 1;
      // Cada corrida tarda más que el intervalo.
      await new Promise((resolve) => setTimeout(resolve, 15));
      running -= 1;
      if (runs === 3) controller.abort();
      if (runs === 1) throw new Error('falla de prueba');
      return 0;
    });
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await runSchedule({ run, intervalMs: 1, signal: controller.signal });
    vi.restoreAllMocks();
    expect(run).toHaveBeenCalledTimes(3);
  });
});
