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
        <div style={{ padding: '40px', background: '#1e1e2e', color: '#fff', width: '100%', height: '100%', overflowY: 'auto' }}>
            <style>
                {`
                @font-face {
                    font-family: '${fontFamily}';
                    src: url('${fontUrl}');
                }
                `}
            </style>

            <div style={{ maxWidth: '800px', margin: '0 auto' }}>
                <div style={{ borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '20px', marginBottom: '40px' }}>
                    <h2 style={{ fontSize: '24px', fontWeight: 600 }}>{t('preview.specialized.fontPreview')}: {filename}</h2>
                    <p style={{ color: 'var(--text-muted)', fontSize: '14px' }}>{t('preview.specialized.fontFamilyId')}: {fontFamily}</p>
                </div>

                <div style={{ display: 'grid', gap: '32px' }}>
                    <section>
                        <h3 style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '12px' }}>{t('preview.specialized.lowercaseUppercase')}</h3>
                        <div style={{ fontFamily, fontSize: '32px', lineHeight: 1.4, background: 'rgba(255,255,255,0.03)', padding: '24px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)' }}>
                            <p>{sampleText.toLowerCase()}</p>
                            <p>{sampleText.toUpperCase()}</p>
                        </div>
                    </section>

                    <section>
                        <h3 style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '12px' }}>{t('preview.specialized.numbersSymbols')}</h3>
                        <div style={{ fontFamily, fontSize: '32px', lineHeight: 1.4, background: 'rgba(255,255,255,0.03)', padding: '24px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)' }}>
                            <p>{sampleNumbers}</p>
                        </div>
                    </section>

                    <section>
                        <h3 style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '12px' }}>{t('preview.specialized.japaneseHiragana')}</h3>
                        <div style={{ fontFamily, fontSize: '32px', lineHeight: 1.4, background: 'rgba(255,255,255,0.03)', padding: '24px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)' }}>
                            <p>{sampleJapanese}</p>
                            <p>{sampleJapaneseFull}</p>
                        </div>
                    </section>

                    <section>
                        <h3 style={{ fontSize: '12px', color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '12px' }}>{t('preview.specialized.sizes')}</h3>
                        <div style={{ fontFamily, background: 'rgba(255,255,255,0.03)', padding: '24px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)', display: 'grid', gap: '16px' }}>
                            <p style={{ fontSize: '12px' }}>12px: {sampleText}</p>
                            <p style={{ fontSize: '16px' }}>16px: {sampleText}</p>
                            <p style={{ fontSize: '24px' }}>24px: {sampleText}</p>
                            <p style={{ fontSize: '36px' }}>36px: {sampleText}</p>
                            <p style={{ fontSize: '48px' }}>48px: {sampleText}</p>
                        </div>
                    </section>
                </div>
            </div>
        </div>
    );
};

export default FontPreview;
