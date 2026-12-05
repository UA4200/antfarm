// Durable run state and a single-run lock. Plain files, no dependencies.
import { readFileSync, writeFileSync, renameSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { emptyState, normalizeState } from './plan.mjs';

const STALE_LOCK_MS = 2 * 3600e3;

export function loadState(path) {
  return existsSync(path) ? normalizeState(JSON.parse(readFileSync(path, 'utf8'))) : emptyState();
}

/** Atomic write: a crash mid-write leaves the previous state.json intact. */
export function saveState(path, state) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, path);
}

export function setMessage(state, key, fields, now) {
  const prev = state.messages[key] ?? { attempts: 0 };
  state.messages[key] = { ...prev, ...fields, updated_at: now.toISOString() };
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/**
 * Take the out-dir lock or throw. A lock whose owner process is gone, or that is older than
 * two hours, is treated as stale and taken over (a crashed run must not block forever).
 */
export function acquireLock(outDir) {
  const path = join(outDir, '.recover.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }), { flag: 'wx' });
      return () => { try { unlinkSync(path); } catch { /* already gone */ } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let owner = {};
      try { owner = JSON.parse(readFileSync(path, 'utf8')); } catch { /* unreadable: treat as stale */ }
      const age = Date.now() - new Date(owner.started_at ?? 0).getTime();
      if (owner.pid && alive(owner.pid) && age < STALE_LOCK_MS) {
        throw new Error(`Another run is in progress (pid ${owner.pid}, started ${owner.started_at}). Lock: ${path}`);
      }
      try { unlinkSync(path); } catch { /* raced with another cleaner */ }
    }
  }
  throw new Error(`Could not take lock ${path}`);
}
