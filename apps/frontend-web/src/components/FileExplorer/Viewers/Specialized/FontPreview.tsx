import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiFetch } from '../../../../lib/api';
import { useFileUrls } from '../Common/ShareContext';
import { eotToFont } from './docFont/eot';
import styles from './FontPreview.module.css';

interface FontPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

/** Sizes of the specimen rows, in px (also their labels). */
const SPECIMEN_SIZES = [12, 16, 24, 36, 48];

const FontPreview: React.FC<FontPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const { contentUrl } = useFileUrls({ shareToken });
    const sourceUrl = contentUrl(fileUuid);
    // An Embedded OpenType file wraps an ordinary font: unwrap it to a blob the FontFace can load.
    const [eotUrl, setEotUrl] = useState<{ source: string; url: string } | null>(null);
    const isEot = /\.eot$/i.test(filename);
    useEffect(() => {
        if (!isEot) return;
        const controller = new AbortController();
        let made = '';
        void (async () => {
            try {
                const res = await apiFetch(sourceUrl, { signal: controller.signal });
                const font = eotToFont(new Uint8Array(await res.arrayBuffer()));
                made = URL.createObjectURL(new Blob([font.buffer as ArrayBuffer]));
                if (!controller.signal.aborted) setEotUrl({ source: sourceUrl, url: made });
            } catch {
                /* the rows stay in the fallback face */
            }
        })();
        return () => {
            controller.abort();
            if (made) URL.revokeObjectURL(made);
        };
    }, [isEot, sourceUrl]);
    const fontUrl = isEot ? (eotUrl?.source === sourceUrl ? eotUrl.url : '') : sourceUrl;
    const fontFamily = useMemo(() => `font-preview-${fileUuid}`, [fileUuid]);

    // The file's glyphs, registered under a family of their own for the rows
    // below. The source is the file's URL, so the face is added at run time
    // through the FontFace API rather than written into a stylesheet. A font
    // that does not load leaves the rows in the fallback face.
    useEffect(() => {
        if (!fontUrl) return;
        const face = new FontFace(fontFamily, `url("${fontUrl}")`);
        document.fonts.add(face);
        face.load().catch(() => {});
        return () => {
            document.fonts.delete(face);
        };
    }, [fontFamily, fontUrl]);

    const sampleText = "The quick brown fox jumps over the lazy dog.";
    const sampleNumbers = "0123456789 !@#$%^&*()_+";
    const sampleJapanese = "いろはにほへと ちりぬるを わかよたれそ つねならむ";
    const sampleJapaneseFull = "あいうえお かきくけこ さしすせそ たちつてと なにぬねの";

    return (
        // A specimen sheet is chrome: the only thing the file contributes is
        // the glyph SHAPES, which is why the blocks below pass `fontFamily`
        // and nothing else. The ink is the app's, so the samples take
        // `--text-primary` from `.vw-ground` like the rest of the page - the
        // old `#fff` was unreadable the moment the viewer followed the theme.
        //
        // `.vw-ground` rather than `.vw-shell`: this element is both the
        // ground and its own scroll container, which the shell's
        // `overflow: hidden` would break.
        <div className={`vw-ground vw-scroll ${styles.specimenSheet}`}>
            <div className={styles.sheetColumn}>
                <div className={styles.header}>
                    <h2 className={styles.title}>{t('preview.specialized.fontPreview')}: {filename}</h2>
                    <p className={styles.familyId}>{t('preview.specialized.fontFamilyId')}: {fontFamily}</p>
                </div>

                <div className={styles.sections}>
                    <section>
                        <h3 className="vw-section">{t('preview.specialized.lowercaseUppercase')}</h3>
                        <div className={`vw-card ${styles.specimenCard}`} style={{ fontFamily }}>
                            <p>{sampleText.toLowerCase()}</p>
                            <p>{sampleText.toUpperCase()}</p>
                        </div>
                    </section>

                    <section>
                        <h3 className="vw-section">{t('preview.specialized.numbersSymbols')}</h3>
                        <div className={`vw-card ${styles.specimenCard}`} style={{ fontFamily }}>
                            <p>{sampleNumbers}</p>
                        </div>
                    </section>

                    <section>
                        <h3 className="vw-section">{t('preview.specialized.japaneseHiragana')}</h3>
                        <div className={`vw-card ${styles.specimenCard}`} style={{ fontFamily }}>
                            <p>{sampleJapanese}</p>
                            <p>{sampleJapaneseFull}</p>
                        </div>
                    </section>

                    <section>
                        <h3 className="vw-section">{t('preview.specialized.sizes')}</h3>
                        <div className={`vw-card ${styles.sizeSpecimens}`} style={{ fontFamily }}>
                            {/* The specimen is drawn at the size each row names. The
                                rows used the type scale, which tops out at 32px, so
                                "36px" and "48px" both showed 32px (PA-322). */}
                            {SPECIMEN_SIZES.map(size => (
                                // off-scale: a font specimen, content rather than chrome; the label is the size.
                                <p key={size} style={{ fontSize: `${size}px` }}>{size}px: {sampleText}</p>
                            ))}
                        </div>
                    </section>
                </div>
            </div>
        </div>
    );
};

export default FontPreview;
