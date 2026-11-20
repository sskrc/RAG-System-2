import { useTranslation } from 'react-i18next';

/**
 * A document drawn as the text it was written as: for one that is too large or too deep to be drawn as Markdown (`inputLimits.ts`) and
 * for one the parser or React could not finish (`MarkdownBoundary.tsx`). It says so, so that the reader does not take it for what the
 * model wrote in its own words.
 */
const PlainText = ({ content }: { content: string }) => {
    const { t } = useTranslation();
    return (
        <>
            <p className="chat-md-plain-note" role="note">{t('chat.ui.markdown.drawnAsText')}</p>
            <pre className="chat-md-plain">{content}</pre>
        </>
    );
};

export default PlainText;
