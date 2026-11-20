import { useContext, type ReactNode } from 'react';
import { InsideChatContext, InsideHostPartContext, usePageTheme } from './chatLayer';
import scope from './chatScope.module.css';

/**
 * The scope of a part of the chat that is drawn with no `AIChat` around it.
 *
 * The chat's sheets read the chat's own names (`--chat-x-*`), and the scope (chatScope.module.css) is what sets them: on
 * `AIChat`'s box, on its layer, and here. `CardBlocks` (the blocks an app's card is drawn from) and `ToolTraceView` are
 * parts of their own that an app may put anywhere, so when no `AIChat` is above them they put the scope round themselves,
 * in the page's theme (`<html data-theme>`, else dark, and followed as the page changes it: what `ChatPortal`'s layer of its own
 * does for what it draws), as a box that takes no box (`display: contents`). Inside an `AIChat` they add nothing: the box
 * above is the scope, in the theme `AIChat` was given.
 *
 * Inside a piece of the app's (`HostPart`) they put the chat's reset back round themselves (`data-chat-own`): the app's markup
 * is not reset, what the chat draws in it is.
 *
 * A page that writes no `--chat-*` and no `--chat-x-*` at all gets the chat's own colours and measures here too.
 */
export const PartScope = ({ children }: { children: ReactNode }) => {
    const inside = useContext(InsideChatContext);
    const inHostPart = useContext(InsideHostPartContext);
    const theme = usePageTheme();
    if (inside && !inHostPart) return children;
    if (inside) {
        return (
            <div className={scope.layer} data-chat-own="">
                <InsideHostPartContext.Provider value={false}>{children}</InsideHostPartContext.Provider>
            </div>
        );
    }
    // What is drawn inside it is inside a scope now: a part in a part adds no second one (in another theme).
    return (
        <div className={`${scope.scope} ${scope.layer}`} data-chat-theme={theme} data-chat-own="">
            <InsideChatContext.Provider value>{children}</InsideChatContext.Provider>
        </div>
    );
};

/**
 * What an app gave the chat to draw (`ChatHost`: `cardKinds`, `FilePreview`, `FileThumbnail`, `ThumbnailSync`, `PlacePicker`, `BackLayer`)
 * is the app's markup, in the app's CSS. The chat's reset (`margin`, `padding`, `box-sizing`; unlayered, so it outweighs a rule of the app's in
 * a layer whatever its weight) does not reach into it: it is round the piece in a box that takes no box.
 */
export const HostPart = ({ children }: { children: ReactNode }) => (
    <div className={scope.hostPart} data-chat-host-part="">
        <InsideHostPartContext.Provider value>{children}</InsideHostPartContext.Provider>
    </div>
);
