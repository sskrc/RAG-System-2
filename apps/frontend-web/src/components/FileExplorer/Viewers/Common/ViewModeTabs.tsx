import React from 'react';

export interface ViewModeTabItem<T extends string> {
    key: T;
    label: React.ReactNode;
}

interface ViewModeTabsProps<T extends string> {
    active: T;
    items: ViewModeTabItem<T>[];
    onChange: (key: T) => void;
    /** Fill the available width with evenly sized buttons (narrow layouts). */
    stretch?: boolean;
}

export function ViewModeTabs<T extends string>({ active, items, onChange, stretch = false }: ViewModeTabsProps<T>) {
    return (
        <div className={`ui-tab-group${stretch ? ' is-stretch' : ''}`}>
            {items.map((item) => (
                <button
                    key={item.key}
                    onClick={() => onChange(item.key)}
                    className={`ui-tab-btn ${active === item.key ? 'is-active' : ''}`}
                >
                    {item.label}
                </button>
            ))}
        </div>
    );
}

export default ViewModeTabs;
