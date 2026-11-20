import { Component, type ErrorInfo, type ReactNode } from 'react';
import PlainText from './PlainText';

interface State {
    failed: boolean;
    /** The text the state is about: a different text is another document, which gets its own try. */
    seen: string;
}

/**
 * A document that cannot be drawn is drawn as the text it is. What the Markdown holds is what a model wrote, and
 * a reply nested thousands deep (`> > > …`, `<div><div>…`) runs react-markdown, the sanitizer and React out of
 * stack: that throw is this part's, and the reader gets the words rather than a message that is not there (the
 * boundary of the message, `MessageBoundary`, is the second net). It tries again when the text changes, since a
 * reply being streamed in is a different document each time.
 */
export class MarkdownBoundary extends Component<{ content: string; children: ReactNode }, State> {
    state: State = { failed: false, seen: this.props.content };

    static getDerivedStateFromError(): Partial<State> {
        return { failed: true };
    }

    static getDerivedStateFromProps(props: { content: string }, state: State): Partial<State> | null {
        return props.content === state.seen ? null : { failed: false, seen: props.content };
    }

    componentDidCatch(error: Error, info: ErrorInfo): void {
        console.error('a Markdown document could not be drawn', error, info.componentStack);
    }

    render(): ReactNode {
        if (this.state.failed) return <PlainText content={this.props.content} />;
        return this.props.children;
    }
}
