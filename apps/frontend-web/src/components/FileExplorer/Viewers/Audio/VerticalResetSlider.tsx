import React from 'react';

interface VerticalResetSliderProps {
    min: number;
    max: number;
    step?: number;
    value: number;
    defaultValue: number;
    onChange: (next: number) => void;
    disabled?: boolean;
    style?: React.CSSProperties;
    title?: string;
}

const VerticalResetSlider: React.FC<VerticalResetSliderProps> = ({
    min,
    max,
    step = 0.01,
    value,
    defaultValue,
    onChange,
    disabled = false,
    style,
    title,
}) => {
    return (
        <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={disabled}
            title={title}
            onChange={(e) => onChange(parseFloat(e.target.value))}
            onDoubleClick={() => onChange(defaultValue)}
            style={{
                writingMode: 'bt-lr' as any,
                WebkitAppearance: 'slider-vertical' as any,
                appearance: 'slider-vertical' as any,
                display: 'block',
                width: 4,
                height: '100%',
                background: 'var(--surface-active)',
                cursor: disabled ? 'not-allowed' : 'pointer',
                // no-outline: range input: a ring needs ::-webkit-slider-thumb too (remaining.md 33)
                outline: 'none',
                ...style,
            }}
        />
    );
};

export default VerticalResetSlider;
