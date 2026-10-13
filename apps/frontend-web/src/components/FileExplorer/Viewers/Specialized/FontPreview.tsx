import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';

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
    const fontUrl = contentUrl(fileUuid);
    const fontFamily = useMemo(() => `font-preview-${fileUuid}`, [fileUuid]);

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
        <div className="vw-ground vw-scroll" style={{ padding: 'var(--space-10)', width: '100%', height: '100%', overflowY: 'auto' }}>
            {/* In the global layer like every non-module stylesheet (global.css). */}
            <style>
                {`
                @layer global {
                  @font-face {
                      font-family: '${fontFamily}';
                      src: url('${fontUrl}');
                  }
                }
                `}
            </style>

            <div style={{ maxWidth: '800px', margin: '0 auto' }}>
                <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: 'var(--space-7)', marginBottom: 'var(--space-10)' }}>
                    <h2 style={{ fontSize: 'var(--text-6)', fontWeight: 'var(--weight-semibold)' }}>{t('preview.specialized.fontPreview')}: {filename}</h2>
                    <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('preview.specialized.fontFamilyId')}: {fontFamily}</p>
                </div>

                <div style={{ display: 'grid', gap: 'var(--space-9)' }}>
                    <section>
                        <h3 className="vw-section">{t('preview.specialized.lowercaseUppercase')}</h3>
                        <div className="vw-card" style={{ fontFamily, fontSize: 'var(--text-7)', lineHeight: 'var(--leading-normal)' }}>
                            <p>{sampleText.toLowerCase()}</p>
                            <p>{sampleText.toUpperCase()}</p>
                        </div>
                    </section>

                    <section>
                        <h3 className="vw-section">{t('preview.specialized.numbersSymbols')}</h3>
                        <div className="vw-card" style={{ fontFamily, fontSize: 'var(--text-7)', lineHeight: 'var(--leading-normal)' }}>
                            <p>{sampleNumbers}</p>
                        </div>
                    </section>

                    <section>
                        <h3 className="vw-section">{t('preview.specialized.japaneseHiragana')}</h3>
                        <div className="vw-card" style={{ fontFamily, fontSize: 'var(--text-7)', lineHeight: 'var(--leading-normal)' }}>
                            <p>{sampleJapanese}</p>
                            <p>{sampleJapaneseFull}</p>
                        </div>
                    </section>

                    <section>
                        <h3 className="vw-section">{t('preview.specialized.sizes')}</h3>
                        <div className="vw-card" style={{ fontFamily, display: 'grid', gap: 'var(--space-6)' }}>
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
