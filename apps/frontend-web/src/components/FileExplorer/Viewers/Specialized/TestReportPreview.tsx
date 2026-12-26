import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, FlaskConical } from 'lucide-react';
import StatusPane from '../../../common/StatusPane';
import { ViewModeTabs } from '../Common/ViewModeTabs';
import { useContentUrl } from '../Common/ShareContext';
import { parseTestReport, type CaseStatus, type TestCase, type TestSuite } from './devArtifact/testReport';
import { useParsedHead } from '../Common/useFileLoad';
import styles from './TestReportPreview.module.css';

// Test results (.junit .trx .tap): the suites and cases as a tree, with the
// counts on top and the failure messages under the failing cases.

interface TestReportPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
}

type Filter = 'all' | 'problems';
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ROWS = 4000;

type Line =
    | { kind: 'suite'; suite: TestSuite; depth: number; open: boolean }
    | { kind: 'case'; test: TestCase; depth: number };

const dotClass: Record<CaseStatus, string> = { pass: styles.pass, fail: styles.fail, error: styles.error, skip: styles.skip };

const seconds = (s: number): string => (s < 0 ? '' : s >= 1 ? `${s.toFixed(2)} s` : `${Math.round(s * 1000)} ms`);

const TestReportPreview: React.FC<TestReportPreviewProps> = ({ fileUuid, filename, shareToken }) => {
    const { t } = useTranslation();
    const contentUrl = useContentUrl(fileUuid, { shareToken });
    const state = useParsedHead(contentUrl, MAX_BYTES, useCallback((bytes: Uint8Array) => parseTestReport(bytes, filename), [filename]));
    const [filter, setFilter] = useState<Filter>('all');
    const [closed, setClosed] = useState<Set<TestSuite>>(new Set());
    const [opened, setOpened] = useState<Set<TestCase>>(new Set());

    const report = state.status === 'ready' ? state.value : null;
    const lines = useMemo(() => {
        if (!report) return [] as Line[];
        const out: Line[] = [];
        const problems = filter === 'problems';
        const stack: Array<[TestSuite, number]> = [];
        // The root is a container; its suites are the first level (a TAP file has one nameless suite).
        for (let i = report.root.suites.length - 1; i >= 0; i--) stack.push([report.root.suites[i], 0]);
        while (stack.length && out.length < MAX_ROWS) {
            const [suite, depth] = stack.pop()!;
            const bad = suite.counts.fail + suite.counts.error;
            if (problems && bad === 0) continue;
            const open = !closed.has(suite);
            if (suite.name || suite.suites.length) out.push({ kind: 'suite', suite, depth, open });
            if (!open) continue;
            const inner = suite.name || suite.suites.length ? depth + 1 : depth;
            const cases = suite.cases.filter(c => !problems || c.status === 'fail' || c.status === 'error');
            const pending: Line[] = cases.map(test => ({ kind: 'case', test, depth: inner }));
            // Cases come before nested suites; push suites first so they pop last.
            for (let i = suite.suites.length - 1; i >= 0; i--) stack.push([suite.suites[i], inner]);
            // The cases are emitted now, in order, before the nested suites.
            for (const p of pending) { if (out.length < MAX_ROWS) out.push(p); }
        }
        return out;
    }, [report, filter, closed]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{t(`preview.devArtifact.err.${state.code}`, { defaultValue: state.detail ?? state.code })}</StatusPane>;
    if (!report) return null;
    const c = report.counts;
    const toggleSuite = (s: TestSuite) => setClosed(prev => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });
    const toggleCase = (tc: TestCase) => setOpened(prev => { const n = new Set(prev); if (n.has(tc)) n.delete(tc); else n.add(tc); return n; });

    return (
        <div className="vw-shell">
            <div className="vw-bar">
                <FlaskConical size={16} />
                <span className="vw-bar-title">{filename}</span>
                <span className="vw-bar-note">{t(`preview.devArtifact.format.${report.format}`)}</span>
                <div className="vw-bar-tabs">
                    <ViewModeTabs<Filter>
                        active={filter}
                        onChange={setFilter}
                        items={[{ key: 'all', label: t('preview.devArtifact.filterAll') }, { key: 'problems', label: t('preview.devArtifact.filterProblems') }]}
                    />
                </div>
            </div>
            <div className={`vw-note vw-note--ruled ${styles.counts}`}>
                <span className={styles.count}>{t('preview.devArtifact.testTotal', { count: c.total })}</span>
                {(['pass', 'fail', 'error', 'skip'] as const).map(k => (c[k] > 0 || k === 'pass' || k === 'fail') && (
                    <span key={k} className={styles.count}><span className={`${styles.dot} ${dotClass[k]}`} />{t(`preview.devArtifact.status.${k}`)} {c[k]}</span>
                ))}
                {report.time > 0 && <span className={styles.count}>{seconds(report.time)}</span>}
                {report.summary.map(([k, v]) => <span key={k} className="vw-bar-note">{t(`preview.devArtifact.sum.${k}`)}: {v}</span>)}
            </div>
            <div className={`vw-scroll ${styles.scroll}`}>
                {lines.length === 0 && <StatusPane tone="info" filled={false} padded>{t('preview.devArtifact.noProblems')}</StatusPane>}
                {lines.map((line, i) => {
                    const pad = { paddingLeft: `calc(var(--space-5) * ${line.depth})` };
                    if (line.kind === 'suite') {
                        const s = line.suite;
                        return (
                            <button key={i} type="button" className="vw-row" style={pad} aria-expanded={line.open} onClick={() => toggleSuite(s)}>
                                {line.open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                <span className={styles.suiteName}>{s.name || filename}</span>
                                <span className={styles.suiteCounts}>{s.counts.pass}/{s.counts.total}{s.counts.fail + s.counts.error > 0 ? ` · ${s.counts.fail + s.counts.error} ✗` : ''}</span>
                                <span className={styles.time}>{seconds(s.time)}</span>
                            </button>
                        );
                    }
                    const tc = line.test;
                    const isOpen = opened.has(tc);
                    return (
                        <div key={i} style={pad}>
                            <button type="button" className="vw-row" aria-expanded={isOpen} onClick={() => toggleCase(tc)}>
                                <span className={`${styles.dot} ${dotClass[tc.status]}`} title={t(`preview.devArtifact.status.${tc.status}`)} />
                                <span className={styles.caseName}>{tc.name}</span>
                                <span className={styles.time}>{seconds(tc.time)}</span>
                            </button>
                            {tc.message && tc.status !== 'pass' && <div className={`${styles.message} ${styles.caseMessage}`}>{tc.message}</div>}
                            {tc.status === 'pass' && tc.message && <div className={styles.message}>{tc.message}</div>}
                            {isOpen && tc.detail && <pre className={`vw-code ${styles.detail}`}>{tc.detail}</pre>}
                        </div>
                    );
                })}
                {lines.length >= MAX_ROWS && <div className="vw-note">{t('preview.devArtifact.rowsShown', { shown: MAX_ROWS, total: c.total })}</div>}
            </div>
        </div>
    );
};

export default TestReportPreview;
