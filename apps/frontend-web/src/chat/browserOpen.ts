import { createContext } from 'react';
import type { BrowserScreenRef } from './chatTypes';

/**
 * Opens the chat's browser panel on a screen a `browser_*` call left (its card in the trace):
 * the page live where the server has the browser, else that screen among the others.
 * Null where there is no panel (a page of the trace shown elsewhere): the card zooms its picture.
 */
export const OpenBrowserContext = createContext<((screen: BrowserScreenRef) => void) | null>(null);
