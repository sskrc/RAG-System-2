import React from 'react';
import { useTranslation } from 'react-i18next';
import type { FcstdNode } from './fcstd';
import styles from './FcstdTree.module.css';

interface FcstdTreeProps {
    nodes: FcstdNode[];
    /** At least one shape was drawn. */
    drawn: boolean;
}

/** The object tree of a FreeCAD document, laid over its shapes. */
const FcstdTree: React.FC<FcstdTreeProps> = ({ nodes, drawn }) => {
    const { t } = useTranslation();
    return (
        <div className={`vw-plate vw-plate--block vw-plate--top-left ${styles.tree}`}>
            <div className={styles.title}>{t('preview.model3dExtra.fcstd.objects', { count: nodes.length })}</div>
            <ul className={styles.list}>
                {nodes.map((node) => (
                    <li key={node.name} className={styles.row} style={{ paddingInlineStart: `calc(var(--space-4) * ${node.depth})` }}>
                        <span>{node.label}</span>
                        <span className="vw-plate-dim">{node.type}{node.hasShape ? '' : ` - ${t('preview.model3dExtra.fcstd.noShape')}`}</span>
                    </li>
                ))}
            </ul>
            {!drawn && <div className="vw-plate-warning">{t('preview.model3dExtra.fcstd.noShapes')}</div>}
        </div>
    );
};

export default FcstdTree;
