import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatCardBodyProps } from '@rag-system/chat-ui/chatHost';
import { ArgumentsPreview, CardSummary, CardTarget, CardWarning, DiffPreview } from '@rag-system/chat-ui/CardBlocks';

/**
 * How RAG-System draws the cards of its own operations (an edit, a move, a
 * delete, a generation, an MCP call): the server's summary and warning, the
 * change as a diff, what it would send, and the file it acts on. These
 * operations carry those under `preview` and `target`, not as an app's card
 * (`card`), so the body reads them as they are.
 */
const OperationCardBody: React.FC<ChatCardBodyProps> = ({ operation, trace, panelKey, panels }) => {
    const { t } = useTranslation();
    const preview = (operation.preview || {}) as Record<string, unknown>;
    const summary = (typeof preview.summary === 'string' && preview.summary) || trace.operation_summary;
    const warning = typeof preview.warning === 'string' && preview.warning
        ? preview.warning
        : (operation.kind === 'delete_file' ? t('chat.operations.deleteWarning') : '');
    return (
        <>
            {summary && <CardSummary>{summary}</CardSummary>}
            {typeof preview.diff === 'string' && preview.diff.trim() && (
                <DiffPreview
                    diff={preview.diff}
                    panelKey={`${panelKey}:diff`}
                    panels={panels}
                    added={typeof preview.added_lines === 'number' ? preview.added_lines : undefined}
                    removed={typeof preview.removed_lines === 'number' ? preview.removed_lines : undefined}
                />
            )}
            {typeof preview.arguments === 'string' && preview.arguments.trim() && (
                <ArgumentsPreview text={preview.arguments} panelKey={`${panelKey}:arguments`} panels={panels} />
            )}
            {warning && <CardWarning>{warning}</CardWarning>}
            {operation.target?.path && (
                <CardTarget label={t('chat.operations.target')}>{operation.target.path}</CardTarget>
            )}
        </>
    );
};

export default OperationCardBody;
