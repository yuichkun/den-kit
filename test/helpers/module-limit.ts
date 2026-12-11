import { onTestFinished } from 'vite-plus/test';
import { WORK_LIMITS } from '../../src/work/files.ts';

/** Exercise the work's module limit with a small patch. */
export function useModuleLimit(modules: number) {
  const previous = WORK_LIMITS.modules;
  onTestFinished(() => {
    Object.assign(WORK_LIMITS, { modules: previous });
  });
  Object.assign(WORK_LIMITS, { modules });
}
