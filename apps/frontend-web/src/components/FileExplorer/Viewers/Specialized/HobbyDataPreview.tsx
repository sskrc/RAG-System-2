import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import StatusPane from '../../../common/StatusPane';
import FinanceView from './hobbyData/FinanceView';
import KnitView from './hobbyData/KnitView';
import LdifView from './hobbyData/LdifView';
import LegacyCalendarView from './hobbyData/LegacyCalendarView';
import OrigamiView from './hobbyData/OrigamiView';
import RecipeView from './hobbyData/RecipeView';
import { parseFinance, type FinanceData } from './hobbyData/finance';
import { parseOxs, type KnitChart } from './hobbyData/knit';
import { parseLdif, parseVcalendar, type LdifEntry, type LegacyItem } from './hobbyData/legacy';
import { parseCp, parseFold, type CreasePattern } from './hobbyData/origami';
import { parseRecipes, type Recipe } from './hobbyData/recipe';
import { decodeText } from './hobbyData/text';
import { errorMessage, useParsedFile } from './hobbyData/useParsedFile';

// The small hobby and household formats that share a loader: recipes
// (Cooklang, Meal-Master, MasterCook, schema.org JSON), accounting files (OFX,
// QIF, MT940, camt.053, Beancount, GnuCash), old calendars (vCalendar 1.0,
// vNote), LDIF directories, crease patterns (FOLD, CP) and OXS stitch charts.
// Each family has its own view under hobbyData/; this picks one by extension.

interface HobbyDataPreviewProps {
    fileUuid: string;
    filename: string;
    shareToken?: string;
    shareParentUuid?: string;
}

type Parsed =
    | { kind: 'recipe'; recipes: Recipe[] }
    | { kind: 'finance'; data: FinanceData }
    | { kind: 'vcal'; items: LegacyItem[] }
    | { kind: 'ldif'; entries: LdifEntry[] }
    | { kind: 'origami'; first: CreasePattern; foldText: string | null }
    | { kind: 'knit'; chart: KnitChart };

const extOf = (name: string) => name.toLowerCase().replace(/^.*\./, '');

function parseAny(bytes: Uint8Array, filename: string): Parsed {
    const ext = extOf(filename);
    switch (ext) {
        case 'cook': case 'mmf': case 'mx2': case 'recipe':
            return { kind: 'recipe', recipes: parseRecipes(bytes, filename) };
        case 'ofx': case 'qfx': case 'qif': case 'mt940': case 'camt': case 'beancount': case 'gnucash':
            return { kind: 'finance', data: parseFinance(bytes, filename) };
        case 'vcs': case 'vnt': case 'cal':
            return { kind: 'vcal', items: parseVcalendar(bytes) };
        case 'ldif':
            return { kind: 'ldif', entries: parseLdif(bytes) };
        case 'fold': {
            const text = decodeText(bytes);
            return { kind: 'origami', first: parseFold(text), foldText: text };
        }
        case 'cp':
            return { kind: 'origami', first: parseCp(decodeText(bytes)), foldText: null };
        case 'oxs':
            return { kind: 'knit', chart: parseOxs(decodeText(bytes)) };
        default:
            throw new Error('format');
    }
}

const HobbyDataPreview: React.FC<HobbyDataPreviewProps> = (props) => {
    const { t } = useTranslation();
    const state = useParsedFile<Parsed>(props, parseAny);
    const bytes = state.status === 'ready' ? state.bytes : null;
    const decode = useCallback(() => (bytes ? decodeText(bytes, 'shift_jis') : ''), [bytes]);

    if (state.status === 'loading') return <StatusPane tone="loading">{t('preview.loadingPreview')}</StatusPane>;
    if (state.status === 'error') return <StatusPane tone="error">{errorMessage(t, state.code, state.message)}</StatusPane>;
    const d = state.data;
    switch (d.kind) {
        case 'recipe': return <RecipeView recipes={d.recipes} filename={props.filename} decode={decode} />;
        case 'finance': return <FinanceView data={d.data} filename={props.filename} decode={extOf(props.filename) === 'gnucash' ? null : decode} />;
        case 'vcal': return <LegacyCalendarView items={d.items} filename={props.filename} decode={decode} />;
        case 'ldif': return <LdifView entries={d.entries} filename={props.filename} decode={decode} />;
        case 'origami': return <OrigamiView first={d.first} foldText={d.foldText} filename={props.filename} decode={decode} />;
        case 'knit': return <KnitView chart={d.chart} filename={props.filename} decode={decode} />;
        default: return null;
    }
};

export default HobbyDataPreview;
