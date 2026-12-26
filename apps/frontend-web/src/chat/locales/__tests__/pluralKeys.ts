/**
 * The sentences that change with a number, in the form i18next reads: `t('x', { count })` looks for `x_one` and
 * `x_other` in English and `x_other` alone in Japanese (`Intl.PluralRules`). A sentence is told by its `_one`, which
 * only a plural has: `…_other` is also what a kind called "other" is named by.
 */

const without = (key: string, suffix: string) => key.slice(0, -suffix.length);

/** The keys (as asked for, with no suffix) whose sentence changes with a number. */
export const pluralBases = (english: Iterable<string>): Set<string> =>
    new Set([...english].filter((key) => key.endsWith('_one')).map((key) => without(key, '_one')));

/** The paths of a catalog as the code asks for them: the forms of a plural are the one key without a suffix. */
export const askedKeys = (paths: Iterable<string>, bases: ReadonlySet<string>): Set<string> => {
    const keys = new Set<string>();
    for (const path of paths) {
        const suffix = ['_one', '_other'].find((end) => path.endsWith(end) && bases.has(without(path, end)));
        keys.add(suffix ? without(path, suffix) : path);
    }
    return keys;
};

/** What is wrong with the plurals of the two catalogs, each as a line for the failure. */
export const pluralProblems = (english: ReadonlySet<string>, japanese: ReadonlySet<string>): string[] => [
    // The suffix of i18next's old JSON (v3), which nothing reads: the number was drawn with the singular.
    ...[...english, ...japanese].filter((key) => key.endsWith('_plural')).map((key) => `${key}: i18next does not read _plural`),
    ...[...pluralBases(english)].flatMap((base) => [
        ...(english.has(`${base}_other`) ? [] : [`${base}_other is missing in en`]),
        ...(japanese.has(`${base}_other`) ? [] : [`${base}_other is missing in ja`]),
        ...(english.has(base) || japanese.has(base) ? [`${base} is never read beside its plural forms`] : []),
    ]),
    ...[...japanese].filter((key) => key.endsWith('_one')).map((key) => `${key}: Japanese has one form, _other`),
];
