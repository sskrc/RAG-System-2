import React from 'react';
import type { ChatScoreViewerProps } from '@rag-system/chat-ui/chatHost';

const AbcScoreViewer = React.lazy(() => import('../FileExplorer/Viewers/Specialized/AbcScoreViewer'));

/** The explorer's ABC score viewer, for a score that is no file of the user's (`ChatHost.ScoreViewer`): read-only, from bytes. */
const ScoreViewer: React.FC<ChatScoreViewerProps> = ({ filename, bytes }) => (
    <AbcScoreViewer fileUuid="" filename={filename} bytes={bytes} readOnly />
);

export default ScoreViewer;
