import React from 'react';
import styles from './VerticalResetSlider.module.css';

interface VerticalResetSliderProps {
    min: number;
    max: number;
    step?: number;
    value: number;
    defaultValue: number;
    onChange: (next: number) => void;
    disabled?: boolean;
    /** Width of the control in px. */
    width?: number;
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
    width = 4,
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
            className={`${styles.slider} ${disabled ? styles.sliderDisabled : styles.sliderEnabled}`}
            style={{ width }}
        />
    );
};

export default VerticalResetSlider;
