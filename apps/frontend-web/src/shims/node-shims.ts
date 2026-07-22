import { Buffer } from 'buffer';
import * as util from 'util';

(window as any).Buffer = Buffer;
(window as any).global = window;
(window as any).util = util;

(window as any).process = {
    env: { NODE_DEBUG: false },
    version: 'v20.0.0',
    nextTick: (cb: (...args: unknown[]) => void, ...args: unknown[]) => queueMicrotask(() => cb(...args)),
    listeners: () => [],
    platform: 'browser',
    browser: true,
    cwd: () => '/',
    binding: (name: string) => { throw new Error('No such binding: ' + name); },
    config: {},
    stdout: { isTTY: false, write: () => {} },
    stderr: { isTTY: false, write: () => {} },
};
