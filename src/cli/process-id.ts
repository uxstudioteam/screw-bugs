import { Layer } from 'effect';
import { ProcessId } from '../core/index.js';

/** Boundary: the ID of this operating-system process, read here and nowhere else. */
export const ProcessIdLive = Layer.sync(ProcessId, () => process.pid);
