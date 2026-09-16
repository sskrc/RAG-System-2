import React, { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useFileUrls } from '../Common/ShareContext';

interface FontPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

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
        <div style={{ padding: 'var(--space-10)', background: 'var(--viewer-canvas)', color: '#fff', width: '100%', height: '100%', overflowY: 'auto' }}>
            <style>
                {`
                @font-face {
                    font-family: '${fontFamily}';
                    src: url('${fontUrl}');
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
                        <h3 style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 'var(--space-5)' }}>{t('preview.specialized.lowercaseUppercase')}</h3>
                        <div style={{ fontFamily, fontSize: 'var(--text-7)', lineHeight: 'var(--leading-normal)', background: 'var(--surface-color)', padding: 'var(--space-8)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-hairline)' }}>
                            <p>{sampleText.toLowerCase()}</p>
                            <p>{sampleText.toUpperCase()}</p>
                        </div>
                    </section>

                    <section>
                        <h3 style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 'var(--space-5)' }}>{t('preview.specialized.numbersSymbols')}</h3>
                        <div style={{ fontFamily, fontSize: 'var(--text-7)', lineHeight: 'var(--leading-normal)', background: 'var(--surface-color)', padding: 'var(--space-8)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-hairline)' }}>
                            <p>{sampleNumbers}</p>
                        </div>
                    </section>

                    <section>
                        <h3 style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 'var(--space-5)' }}>{t('preview.specialized.japaneseHiragana')}</h3>
                        <div style={{ fontFamily, fontSize: 'var(--text-7)', lineHeight: 'var(--leading-normal)', background: 'var(--surface-color)', padding: 'var(--space-8)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-hairline)' }}>
                            <p>{sampleJapanese}</p>
                            <p>{sampleJapaneseFull}</p>
                        </div>
                    </section>

                    <section>
                        <h3 style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 'var(--space-5)' }}>{t('preview.specialized.sizes')}</h3>
                        <div style={{ fontFamily, background: 'var(--surface-color)', padding: 'var(--space-8)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-hairline)', display: 'grid', gap: 'var(--space-6)' }}>
                            <p style={{ fontSize: 'var(--text-2)' }}>12px: {sampleText}</p>
                            <p style={{ fontSize: 'var(--text-4)' }}>16px: {sampleText}</p>
                            <p style={{ fontSize: 'var(--text-6)' }}>24px: {sampleText}</p>
                            <p style={{ fontSize: 'var(--text-7)' }}>36px: {sampleText}</p>
                            <p style={{ fontSize: 'var(--text-7)' }}>48px: {sampleText}</p>
                        </div>
                    </section>
                </div>
            </div>
        </div>
    );
};

export default FontPreview;
