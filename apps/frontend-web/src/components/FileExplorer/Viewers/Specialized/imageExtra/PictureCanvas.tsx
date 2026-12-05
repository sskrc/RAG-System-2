import React, { useEffect, useRef } from 'react';
import styles from './PictureCanvas.module.css';

interface PictureCanvasProps {
    source: HTMLCanvasElement;
    label: string;
}

/** A canvas drawn from another, scaled to the width it is given (the pixels are the picture's own). */
const PictureCanvas: React.FC<PictureCanvasProps> = ({ source, label }) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const target = ref.current;
        if (!target) return;
        target.width = source.width;
        target.height = source.height;
        target.getContext('2d')?.drawImage(source, 0, 0);
    }, [source]);
    return <canvas ref={ref} className={styles.picture} role="img" aria-label={label} />;
};

export default PictureCanvas;
