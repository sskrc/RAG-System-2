import 'react';

declare module 'react' {
    /**
     * Allow CSS custom properties in a `style` object.
     *
     * Used where a class owns the `:hover` rule (which inline styles cannot
     * express) but each call site supplies its own colors — see
     * `.ui-state-row` in index.css.
     */
    interface CSSProperties {
        [customProperty: `--${string}`]: string | number | undefined;
    }
}
