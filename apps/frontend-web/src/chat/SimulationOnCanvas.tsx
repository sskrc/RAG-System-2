import React from 'react';
import { useTranslation } from 'react-i18next';
import { PanelRight } from 'lucide-react';
import type { SimulationRef } from './chatTypes';
import { controls } from './chatControls';
import styles from './SimulationOnCanvas.module.css';

/**
 * A page of the thread where the page's work area shows them (the design
 * page's canvas, design-workspace-2026-11-23.md D4): its title and size, and a
 * button that puts it on the canvas. The canvas draws it and runs it; the line
 * does neither.
 */
const SimulationOnCanvas: React.FC<{ simulation: SimulationRef; onOpen: (id: string) => void }> = ({ simulation, onOpen }) => {
    const { t } = useTranslation();
    return (
        <div className={styles.line}>
            <span className={`${controls.ellipsis} ${styles.title}`}>{simulation.title}</span>
            <span className={styles.size}>{t('chat.simulation.size', { size: (simulation.size / 1024).toFixed(1) })}</span>
            <button type="button" className={`${controls.secondaryAction} ${styles.open}`} onClick={() => onOpen(simulation.id)}>
                <PanelRight size={13} />
                {t('chat.simulation.openOnCanvas')}
            </button>
        </div>
    );
};

export default SimulationOnCanvas;
