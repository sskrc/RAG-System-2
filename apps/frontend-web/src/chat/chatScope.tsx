import './chatScope.skin.css';
import styles from './chatScope.module.css';

/**
 * The classes of the chat's scope (`chatScope.module.css`: the theme's colours, the measures, the type), and the reset, the
 * focus ring and the scrollbar that go with them (`chatScope.skin.css`: rules for the elements inside the scope, which a
 * CSS Module may not hold). `scope` is the box of a chat, `layer` a scope that takes no box of its own, `hostPart` what the
 * app drew inside.
 */
export const scope = { scope: styles.scope, layer: styles.layer, hostPart: styles.hostPart };
