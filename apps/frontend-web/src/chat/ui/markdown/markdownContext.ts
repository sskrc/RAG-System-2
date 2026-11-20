import { createContext } from 'react';

/** `allowImageSrc` of the document being drawn, for the parts drawn below it (a picture, a diagram's references, a PlantUML address). */
export const ImageSrcPolicyContext = createContext<((src: string) => boolean) | null>(null);

/** True inside a link, where a picture keeps the link instead of opening the lightbox. */
export const InsideLinkContext = createContext(false);
