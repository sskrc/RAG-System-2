import { describe, expect, it } from 'vitest';
import { FILE_KINDS, FILE_KIND_EXTENSIONS, FILE_NAME_KINDS } from '../../../../utils/fileExtensions';
import { iconRuleFor } from '../fileIconRules';

// architecture-review-file-icons-2026-10-18.md: a kind added to the table
// gets an icon of its own, not the plain file one by default.
describe('the file icon rules', () => {
    it('give every extension of every kind an icon', () => {
        const plain: string[] = [];
        for (const kind of FILE_KINDS) {
            // by design: an extension another format has too says nothing about what the file is, so it keeps the plain icon
            if (kind === 'fmMusicShared' || kind === 'rhythmChartShared' || kind === 'captionShared') continue;
            for (const extension of FILE_KIND_EXTENSIONS[kind]) {
                if (!iconRuleFor(`sample.${extension}`)) plain.push(`${kind}:${extension}`);
            }
        }
        for (const name of Object.keys(FILE_NAME_KINDS)) {
            if (!iconRuleFor(name)) plain.push(name);
        }
        expect(plain).toEqual([]);
    });

    it('match the specific before the general', () => {
        expect(iconRuleFor('main.rs')?.extensions).toContain('rs');
        expect(iconRuleFor('budget.csv')?.icon.displayName).toBe('FileSpreadsheet');
        expect(iconRuleFor('logo.svg')?.extensions).toEqual(['svg']);
        expect(iconRuleFor('backup.tar.gz')?.kinds).toContain('archive');
        expect(iconRuleFor('board.kicad_pcb')?.kinds).toContain('kicad');
        expect(iconRuleFor('notes.md')?.kinds).toEqual(['text']);
        expect(iconRuleFor('unknown.zzzz')).toBeNull();
    });

    it('draw FM music whose extension is its own as sound', () => {
        for (const name of ['song.vgm', 'a.nsf', 'a.kss', 'a.m26', 'a.s98']) {
            expect(iconRuleFor(name)?.icon, name).toBe(iconRuleFor('song.mp3')?.icon);
        }
    });

    it('do not draw as sound what only might be: .m is MATLAB and Objective-C, .m2 Macaulay2, .mdx Markdown, .syx any MIDI dump, and the voice files (.opm .tfi .dmp .y12) have no mark inside', () => {
        for (const name of ['plot.m', 'Greeter.m', 'ring.m2', 'a.mz', 'page.mdx', 'bank.syx', 'a.opm', 'a.tfi', 'crash.dmp', 'a.y12']) {
            expect(iconRuleFor(name)?.icon, name).not.toBe(iconRuleFor('song.mp3')?.icon);
        }
        // the plain file icon: no rule at all
        for (const name of ['plot.m', 'Greeter.m', 'ring.m2', 'a.mz', 'bank.syx', 'a.opm']) expect(iconRuleFor(name), name).toBeNull();
        // `.dmp` is a Windows minidump too (Q13): the developer / forensic kind gives it the config icon, not the sound one
    });
});
