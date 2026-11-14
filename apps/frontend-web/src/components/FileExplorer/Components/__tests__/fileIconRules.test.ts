import { describe, expect, it } from 'vitest';
import { FILE_KINDS, FILE_KIND_EXTENSIONS, FILE_NAME_KINDS } from '../../../../utils/fileExtensions';
import { iconRuleFor } from '../fileIconRules';

// architecture-review-file-icons-2026-10-18.md: a kind added to the table
// gets an icon of its own, not the plain file one by default.
describe('the file icon rules', () => {
    it('give every extension of every kind an icon', () => {
        const plain: string[] = [];
        for (const kind of FILE_KINDS) {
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

    it('draw FM music as sound', () => {
        for (const name of ['song.m2', 'song.vgm', 'song.m', 'song.mdx']) {
            expect(iconRuleFor(name)?.icon).toBe(iconRuleFor('song.mp3')?.icon);
        }
    });
});
