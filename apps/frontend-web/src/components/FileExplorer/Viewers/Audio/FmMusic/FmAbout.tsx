import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { loadAbout, type AboutResult } from './aboutLoader';
import type { AboutLink, AboutModel, AboutRuntimePart, AboutSample, AboutUpstream } from './aboutNotices';
import styles from './FmAbout.module.css';

// "About this player": the engine's name, licence, copyright, where the software it is built from comes from and whether RAG-System changed it,
// the data it plays from, where the source can be had, and the whole notice file. It is the notices of the bundle (notices.json, made from
// engines.json), shown as they say; what the bundle says is read once the section is opened, and a bundle that cannot be read gives
// a sentence that it could not (the viewer is not waiting for it). Every string is put in as text: nothing in the file is markup, and a link
// is only what aboutNotices.ts made one of.

interface FmAboutProps {
    /** The engine's name in the notices (`FmEngineRow.noticesId`, passed down by FmMusicSource). */
    engineId: string;
    /** How the notices are had; the screen's own by default, a test's own otherwise. */
    load?: (engineId: string, language: string) => Promise<AboutResult>;
}

type Settled = { engineId: string; language: string; result: AboutResult };

const External: React.FC<{ href: string | null; children: React.ReactNode }> = ({ href, children }) =>
    href ? <a className={styles.link} href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>;

const Fact: React.FC<{ label: string; children: React.ReactNode; mono?: boolean }> = ({ label, children, mono }) => (
    <>
        <dt className={styles.key}>{label}</dt>
        <dd className={`${styles.value}${mono ? ` ${styles.mono}` : ''}`}>{children}</dd>
    </>
);

const LinkText: React.FC<{ link: AboutLink | null }> = ({ link }) => (link ? <External href={link.href}>{link.text}</External> : null);

const Upstream: React.FC<{ upstream: AboutUpstream }> = ({ upstream }) => {
    const { t } = useTranslation();
    return (
        <section className={styles.group} aria-label={upstream.name || upstream.id}>
            <p className={styles.name}>{upstream.name || upstream.id}</p>
            <dl className={styles.facts}>
                {upstream.license && <Fact label={t('preview.fmMusic.about.license')}>{upstream.license}</Fact>}
                {upstream.copyright && <Fact label={t('preview.fmMusic.about.copyright')}>{upstream.copyright}</Fact>}
                {upstream.repo.text && <Fact label={t('preview.fmMusic.about.project')}><LinkText link={upstream.repo} /></Fact>}
                {upstream.commit && <Fact label={t('preview.fmMusic.about.commit')} mono><LinkText link={upstream.commit} /></Fact>}
                <Fact label={t('preview.fmMusic.about.changes')}>
                    {upstream.modified ? t('preview.fmMusic.about.changedYes', { patches: upstream.patches.join(', ') }) : t('preview.fmMusic.about.changedNo')}
                </Fact>
            </dl>
            {upstream.licenseTextUrl && <p className={styles.note}><External href={upstream.licenseTextUrl}>{t('preview.fmMusic.about.licenseText')}</External></p>}
            {upstream.provenance.length > 0 && (
                <>
                    <div className="vw-section">{t('preview.fmMusic.about.provenance')}</div>
                    <div className={styles.provenance}>
                        {upstream.provenance.map((line, index) => <p key={index} className={styles.value}>{line}</p>)}
                    </div>
                </>
            )}
        </section>
    );
};

const Sample: React.FC<{ sample: AboutSample }> = ({ sample }) => {
    const { t } = useTranslation();
    return (
        <section className={styles.group} aria-label={sample.title || sample.id}>
            <p className={styles.name}>{sample.title || sample.id}</p>
            <dl className={styles.facts}>
                {sample.license && <Fact label={t('preview.fmMusic.about.license')}>{sample.license}</Fact>}
                {sample.copyright && <Fact label={t('preview.fmMusic.about.copyright')}>{sample.copyright}</Fact>}
                {sample.generator && <Fact label={t('preview.fmMusic.about.generator')} mono>{sample.generator}</Fact>}
                {sample.sha256 && <Fact label="SHA-256" mono>{sample.sha256}</Fact>}
            </dl>
            {sample.licenseTextUrl && <p className={styles.note}><External href={sample.licenseTextUrl}>{t('preview.fmMusic.about.licenseText')}</External></p>}
        </section>
    );
};

const RuntimePart: React.FC<{ part: AboutRuntimePart }> = ({ part }) => {
    const { t } = useTranslation();
    return (
        <li>
            {part.name || part.id}
            {part.license && ` (${part.license})`}
            {part.licenseTextUrl && <> <External href={part.licenseTextUrl}>{t('preview.fmMusic.about.licenseText')}</External></>}
        </li>
    );
};

const Notices: React.FC<{ model: AboutModel }> = ({ model }) => {
    const { t } = useTranslation();
    return (
        <>
            <section className={styles.group}>
                {model.title && <p className={styles.name}>{model.title}</p>}
                <dl className={styles.facts}>
                    {model.license && <Fact label={t('preview.fmMusic.about.license')}>{model.license}</Fact>}
                </dl>
                <p className={styles.note}>{t('preview.fmMusic.about.wrapper')}</p>
            </section>
            {model.provenance.length > 0 && (
                <>
                    <div className="vw-section">{t('preview.fmMusic.about.provenance')}</div>
                    <div className={styles.provenance}>
                        {model.provenance.map((line, index) => <p key={index} className={styles.value}>{line}</p>)}
                    </div>
                </>
            )}
            {model.upstreams.length > 0 && <div className="vw-section">{t('preview.fmMusic.about.upstreams')}</div>}
            {model.upstreams.map((upstream) => <Upstream key={upstream.id} upstream={upstream} />)}
            {model.samples.length > 0 && <div className="vw-section">{t('preview.fmMusic.about.samples')}</div>}
            {model.samples.map((sample) => <Sample key={sample.id} sample={sample} />)}
            {model.runtime.length > 0 && (
                <>
                    <div className="vw-section">{t('preview.fmMusic.about.runtime')}</div>
                    {model.toolchain && <p className={styles.note}>{t('preview.fmMusic.about.builtWith', { toolchain: model.toolchain })}</p>}
                    <ul className={styles.parts}>{model.runtime.map((part) => <RuntimePart key={part.id} part={part} />)}</ul>
                </>
            )}
            {model.sourceOffer && (
                <>
                    <div className="vw-section">{t('preview.fmMusic.about.sourceOffer')}</div>
                    <p className={styles.value}>
                        {t('preview.fmMusic.about.sourceOfferText', { asset: model.sourceOffer.asset, path: model.sourceOffer.path })}
                        {model.sourceOffer.href && <> <a className={styles.link} href={model.sourceOffer.href} download>{t('preview.fmMusic.about.sourceDownload')}</a></>}
                    </p>
                </>
            )}
            {model.noticesUrl && <p className={styles.note}><External href={model.noticesUrl}>{t('preview.fmMusic.about.thirdParty')}</External></p>}
        </>
    );
};

const FmAbout: React.FC<FmAboutProps> = ({ engineId, load = loadAbout }) => {
    const { t, i18n } = useTranslation();
    const language = i18n?.language ?? 'en';
    const [opened, setOpened] = useState(false);
    const [settled, setSettled] = useState<Settled | null>(null);

    // read once the section has been opened, and again if the engine or the language is not the one that was read
    useEffect(() => {
        if (!opened) return undefined;
        let live = true;
        const done = (result: AboutResult) => {
            if (live) setSettled({ engineId, language, result });
        };
        load(engineId, language).then(done, () => done({ kind: 'failed' }));
        return () => {
            live = false;
        };
    }, [opened, engineId, language, load]);

    const result = settled?.engineId === engineId && settled.language === language ? settled.result : null;

    return (
        <details className={styles.about} onToggle={(event) => { if (event.currentTarget.open) setOpened(true); }}>
            <summary className={styles.summary}>{t('preview.fmMusic.about.title')}</summary>
            {opened && (
                <div className={styles.body}>
                    {result === null && <p className={styles.note} role="status">{t('preview.fmMusic.about.loading')}</p>}
                    {result?.kind === 'failed' && <p className={styles.note} role="status">{t('preview.fmMusic.about.failed')}</p>}
                    {result?.kind === 'ready' && <Notices model={result.model} />}
                </div>
            )}
        </details>
    );
};

export default FmAbout;
