import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import ScriptedPreviewFrame from '@rag-system/ui-kit/components/ScriptedPreviewFrame';
import { buildTsxPreviewDocument } from './tsxPreviewDocument';
import type { EditorPreviewProps } from './editorPreviews';

/** A TSX / JSX component, compiled and run in a sandboxed page of its own. */
const TsxPreviewFrame: React.FC<EditorPreviewProps> = ({ value }) => {
    const { t } = useTranslation();
    const runtimeErrorMessage = t('preview.textEditor.tsxRuntimeUnavailable');
    const html = useMemo(
        () => buildTsxPreviewDocument(value, runtimeErrorMessage, window.location.origin),
        [value, runtimeErrorMessage],
    );
    return (
        <ScriptedPreviewFrame
            title={t('preview.tsxPreview')}
            sandbox="allow-scripts allow-popups"
            html={html}
            className="vw-paper-frame vw-paper-frame--fill"
            data-theme="light"
        />
    );
};

export default TsxPreviewFrame;
