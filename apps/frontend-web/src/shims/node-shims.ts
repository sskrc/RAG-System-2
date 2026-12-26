import { Buffer } from 'buffer';
import * as util from 'util';

// The globals Node packages expect, which `Window` does not declare.
const globals = window as unknown as Record<string, unknown>;

globals.Buffer = Buffer;
globals.global = window;
globals.util = util;

globals.process = {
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
