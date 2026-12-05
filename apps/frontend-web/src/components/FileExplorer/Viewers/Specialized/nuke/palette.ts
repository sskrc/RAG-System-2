/**
 * The fills of the node boxes in the Nuke graph.
 *
 * Drawing data: Nuke itself tints nodes by the family of the operation (sources
 * green-grey, colour operations blue, merges orange ...) and the graph is read
 * by those hues. They sit on the white page Graphviz draws, with dark ink.
 */

type Family = 'source' | 'color' | 'merge' | 'filter' | 'transform' | 'output' | 'threeD' | 'other';

const FILL: Readonly<Record<Family, string>> = {
    source: '#bfe3b4',
    color: '#b7d0f2',
    merge: '#f4cf9a',
    filter: '#d8c4ee',
    transform: '#f2b7c4',
    output: '#f0e38e',
    threeD: '#aee3e0',
    other: '#dfe3ea',
};

/** Node border and edge ink. */
export const GRAPH_INK = '#2b3340';
export const GRAPH_EDGE = '#6c7686';

function familyOf(cls: string): Family {
    if (/^(Read|Constant|ColorBar|ColorWheel|CheckerBoard2?|Noise|Radial|Ramp|Rectangle|Text2?|PostageStamp|Input|Dot)$/.test(cls)) return cls === 'Dot' ? 'other' : 'source';
    if (/^(Write|Viewer|Output|DiskCache|Precomp)$/.test(cls)) return 'output';
    if (/^(Merge2?|Keymix|Copy|ShuffleCopy|Shuffle2?|Switch|Dissolve|AddMix|Premult|Unpremult|ChannelMerge|Remove|Roto|RotoPaint|Keyer|Primatte|IBKGizmo|Difference)$/.test(cls)) return 'merge';
    if (/^(Grade|ColorCorrect|ColorLookup|HueCorrect|Saturation|Gamma|Invert|Clamp|Multiply|Add|Expression|ColorMatrix|OCIO\w*|Colorspace|Log2Lin|Unpremult|CDL|OCIOCDLTransform|EXPTool|HSVTool|Histogram)$/.test(cls)) return 'color';
    if (/^(Blur|Defocus|ZDefocus2?|Sharpen|Median|Erode|FilterErode|Dilate|EdgeBlur|Glow2?|Convolve|Denoise\d*|VectorBlur2?|MotionBlur2D|Soften|DirBlurWrapper)$/.test(cls)) return 'filter';
    if (/^(Transform|TransformMasked|Reformat|Crop|CornerPin2D|Tracker\d*|Card2?|Camera\d*|Axis\d*|Scene|ScanlineRender2?|ReadGeo2?|Project3D2?|Sphere|Cube|Light\d*|MergeGeo|TransformGeo|STMap|LensDistortion\d*|Mirror2?|Position|Flip|Flop|Rotate|FrameHold|TimeOffset|Retime|Slate)$/.test(cls)) {
        return /^(Card2?|Camera\d*|Axis\d*|Scene|ScanlineRender2?|ReadGeo2?|Project3D2?|Sphere|Cube|Light\d*|MergeGeo|TransformGeo)$/.test(cls) ? 'threeD' : 'transform';
    }
    return 'other';
}

export const nodeFill = (cls: string): string => FILL[familyOf(cls)];
