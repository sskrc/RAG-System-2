import React from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface BreadcrumbsProps {
    pathStack: { id: any, name: string }[];
    onNavigate: (id: any, name: string) => void;
    onDropToFolder?: (inos: any[], targetIno: any) => void;
    /** Crumb currently hovered by a touch drag-move (highlight only). */
    touchDropTargetIno?: number | null;
}

const Breadcrumbs: React.FC<BreadcrumbsProps> = ({ pathStack, onNavigate, onDropToFolder, touchDropTargetIno }) => {
    const { t } = useTranslation();
    const [dragOverIno, setDragOverIno] = React.useState<any | null>(null);
    const springLoadTimerRef = React.useRef<NodeJS.Timeout | null>(null);

    const handleDragOver = (e: React.DragEvent, p: { id: any, name: string }) => {
        e.preventDefault();
        if (dragOverIno !== p.id) {
            setDragOverIno(p.id);

            // Clear existing timer
            if (springLoadTimerRef.current) clearTimeout(springLoadTimerRef.current);

            // Spring-loading: navigate after a short hover
            springLoadTimerRef.current = setTimeout(() => {
                onNavigate(p.id, p.name);
                setDragOverIno(null);
            }, 600);
        }
    };

    const handleDragLeave = () => {
        setDragOverIno(null);
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }
    };

    const handleDrop = (e: React.DragEvent, p: { id: any, name: string }) => {
        e.preventDefault();
        setDragOverIno(null);
        if (springLoadTimerRef.current) {
            clearTimeout(springLoadTimerRef.current);
            springLoadTimerRef.current = null;
        }

        if (onDropToFolder) {
            try {
                const data = e.dataTransfer.getData('application/json');
                if (data) {
                    const inos = JSON.parse(data) as number[];
                    const validInos = inos.filter(id => id !== p.id);
                    if (validInos.length > 0) {
                        onDropToFolder(validInos, p.id);
                    }
                }
            } catch (err) {
                console.error("Breadcrumb drop failed:", err);
            }
        }
    };

    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: 'var(--text-muted)', marginBottom: '2px', userSelect: 'none' }}>
            {pathStack.map((p, i) => (
                <React.Fragment key={p.id}>
                    <span
                        data-touch-drop-ino={p.id}
                        onClick={() => onNavigate(p.id, p.name)}
                        onDragOver={(e) => handleDragOver(e, p)}
                        onDragLeave={handleDragLeave}
                        onDrop={(e) => handleDrop(e, p)}
                        style={{
                            cursor: 'pointer',
                            color: i === pathStack.length - 1 ? 'var(--text-secondary)' : 'var(--text-muted)',
                            background: (dragOverIno === p.id || touchDropTargetIno === p.id) ? 'rgba(129, 140, 248, 0.2)' : 'transparent',
                            padding: '2px 6px',
                            borderRadius: '4px',
                            outline: (dragOverIno === p.id || touchDropTargetIno === p.id) ? '1px dashed var(--accent-primary)' : 'none',
                            transition: 'all 0.2s ease'
                        }}
                    >
                        {p.name === 'Root' ? t('explorer.root') : p.name}
                    </span>
                    {i < pathStack.length - 1 && <ChevronRight size={12} />}
                </React.Fragment>
            ))}
        </div>
    );
};

export default Breadcrumbs;
