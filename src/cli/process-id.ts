import { Layer } from 'effect';
import { ProcessId } from '../core/index.js';

/** Boundary: the ID of this operating-system process, read here and nowhere else. */
export const ProcessIdLive = Layer.sync(ProcessId, () => process.pid);

/** This process's ID, and whether another one runs, for the lock of `install`. Boundary: as above. */
export const processes = {
  id: process.pid,
  isRunning: (pid: number): boolean => {
    try {
      // Signal 0 sends nothing: it only says whether there is a process to send one to.
      return process.kill(pid, 0);
    } catch (error) {
      return (error as { readonly code?: unknown }).code === 'EPERM';
    }
  },
};
