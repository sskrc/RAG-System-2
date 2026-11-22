import React from 'react';
import { useTranslation } from 'react-i18next';
import RagSystemChat from '../RagSystemChat/RagSystemChat';
import DesignWorkspace from './DesignWorkspace';

/**
 * The design page (`/design`, design-workspace-2026-11-23.md D4): the chat
 * with its design conversations, a narrow column on the left, and the canvas
 * of the conversation's designs taking the rest.
 */
const DesignPage: React.FC<{ onMenuClick?: () => void }> = ({ onMenuClick }) => {
    const { t } = useTranslation();
    return <RagSystemChat onMenuClick={onMenuClick} kind="design" workspace={DesignWorkspace} pageTitle={t('design.title')} newConversationLabel={t('design.new')} followsAddress />;
};

export default DesignPage;
