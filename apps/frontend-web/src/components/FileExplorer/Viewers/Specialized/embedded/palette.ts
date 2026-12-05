/**
 * Colours of the robot scene's shapes.
 *
 * Drawing data, not chrome: they sit in a three.js scene on the fixed
 * `STAGE.ground`, so they are chosen once for that dark ground and do not
 * follow the theme. A shape the file gives no colour for takes the next of
 * these, so neighbouring links can be told apart.
 */

export const LINK_COLORS: readonly string[] = ['#7aa2f7', '#9ece6a', '#e0af68', '#bb9af7', '#7dcfff', '#f7768e', '#73daca', '#ff9e64'];

/** Emissive tint of the link picked in the tree. */
export const SELECTED_GLOW = '#3b6ef5';
