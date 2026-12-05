import React from 'react';
import { useTranslation } from 'react-i18next';
import { scalarRampCss, type ScalarSet } from './model3d/scalars';
import styles from './ThreeDScalarPicker.module.css';

interface ThreeDScalarPickerProps {
    scalars: ScalarSet;
    value: string;
    onChange: (name: string) => void;
}

const formatNumber = (v: number): string => (Math.abs(v) >= 1000 || (v !== 0 && Math.abs(v) < 0.01) ? v.toExponential(2) : String(Math.round(v * 1000) / 1000));

/** The arrays of a model (VTK point / cell data, GIFTI scalars) to colour it by, with the colour scale. */
const ThreeDScalarPicker: React.FC<ThreeDScalarPickerProps> = ({ scalars, value, onChange }) => {
    const { t } = useTranslation();
    const range = value ? scalars.ranges[value] : null;
    return (
        <div className={`vw-plate vw-plate--top-left ${styles.picker}`}>
            <select
                className="vw-field"
                value={value}
                aria-label={t('preview.model3d.colorBy')}
                title={t('preview.model3d.colorBy')}
                onChange={(e) => onChange(e.target.value)}
            >
                <option value="">{t('preview.model3d.plain')}</option>
                {scalars.names.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            {range && (
                <div className={styles.legend}>
                    <span className={styles.value}>{formatNumber(range[0])}</span>
                    <span className={styles.ramp} style={{ background: scalarRampCss() }} />
                    <span className={styles.value}>{formatNumber(range[1])}</span>
                </div>
            )}
        </div>
    );
};

export default ThreeDScalarPicker;
