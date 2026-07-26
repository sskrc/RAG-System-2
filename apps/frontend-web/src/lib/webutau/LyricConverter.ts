import { kanaToRomaji } from '../utaformatix-core/JapaneseData';

/**
 * Converts arbitrary note lyrics (kana, romaji, English words, VCV-style
 * "a あ" lyrics) into a sequence of CV morae that a Japanese UTAU voicebank
 * can pronounce.
 */

const kanaSet = new Set<string>();
const kanaToRomajiMap = new Map<string, string>();
const romajiToKanaMap = new Map<string, string>();
for (const [kana, romaji] of kanaToRomaji) {
    kanaSet.add(kana);
    if (!kanaToRomajiMap.has(kana)) kanaToRomajiMap.set(kana, romaji);
    if (!romajiToKanaMap.has(romaji)) romajiToKanaMap.set(romaji, kana);
}
const romajiListByLength = [...romajiToKanaMap.keys()]
    .filter(r => /^[a-z]+$/.test(r))
    .sort((a, b) => b.length - a.length);

const VOWEL_KANA: Record<string, string> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' };
const SMALL_KANA = 'ぁぃぅぇぉゃゅょゎ';
const REST_LYRICS = new Set(['', 'r', 'rest', 'br', 'sil', 'pau', 'ap', 'sp', '息']);
// A lone elongation mark continues the previous note's vowel
const EXTEND_LYRICS = new Set(['ー', '-', '−', '+']);

export interface LyricMorae {
    morae: string[];
    isRest: boolean;
}

function katakanaToHiragana(text: string): string {
    return text.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

function isHiraganaChar(c: string): boolean {
    const code = c.charCodeAt(0);
    return (code >= 0x3041 && code <= 0x3096) || c === 'ー';
}

/** Returns the sustained vowel kana of a mora ("か" -> "あ", "ん" -> "ん"). */
function vowelKanaOf(mora: string): string | null {
    const romaji = kanaToRomajiMap.get(mora);
    if (!romaji) return null;
    if (romaji === 'n') return 'ん';
    const last = romaji[romaji.length - 1];
    return VOWEL_KANA[last] ?? null;
}

export function moraVowelFallback(mora: string): string | null {
    return vowelKanaOf(mora);
}

function splitKana(text: string, prevVowel: string | null = null): string[] {
    const morae: string[] = [];
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === 'っ') { i++; continue; } // geminate: shortening handled implicitly
        if (c === 'ー') {
            // After a mora, "ー" just sustains it (the renderer stretches the
            // vowel anyway). At the head of a lyric it continues the previous
            // note's vowel.
            if (morae.length === 0 && prevVowel) morae.push(prevVowel);
            i++;
            continue;
        }
        const next = text[i + 1];
        if (next && SMALL_KANA.includes(next)) {
            const combo = c + next;
            morae.push(kanaSet.has(combo) ? combo : c);
            i += 2;
            continue;
        }
        morae.push(c);
        i++;
    }
    return morae;
}

/** Strict romaji parse ("konnichiwa" -> こんにちわ). Returns null if it doesn't parse cleanly. */
function parseRomaji(text: string): string[] | null {
    const morae: string[] = [];
    let i = 0;
    while (i < text.length) {
        // Syllabic n: "n" followed by a consonant (or end of word)
        if (text[i] === 'n') {
            const next = text[i + 1];
            if (!next || (!'aiueoy'.includes(next))) {
                morae.push('ん');
                i++;
                continue;
            }
        }
        // Sokuon: doubled consonant (kk, tt, pp, ss...)
        if (text[i] === text[i + 1] && !'aiueon'.includes(text[i])) {
            i++;
            continue;
        }
        let matched = false;
        for (const romaji of romajiListByLength) {
            if (text.startsWith(romaji, i)) {
                const kana = romajiToKanaMap.get(romaji)!;
                if (kana === 'ー') return null;
                morae.push(kana);
                i += romaji.length;
                matched = true;
                break;
            }
        }
        if (!matched) return null;
    }
    return morae.length > 0 ? morae : null;
}

// ---------------------------------------------------------------------------
// English -> kana transliteration (rule based, good enough for singing).
// ---------------------------------------------------------------------------

const EN_EXCEPTIONS: Record<string, string> = {
    hello: 'はろー', yeah: 'いぇー', baby: 'べいびー', music: 'みゅーじっく',
    the: 'ざ', a: 'あ', i: 'あい', you: 'ゆー', to: 'とぅ', of: 'おぶ',
    is: 'いず', are: 'あー', was: 'わず', were: 'わー', do: 'どぅ', does:'だず',
    one: 'わん', two: 'とぅー', once: 'わんす', what: 'わっと', who: 'ふー',
    love: 'らぶ', have: 'はぶ', gonna: 'ごな', wanna: 'わな', gotta: 'がた',
    my: 'まい', me: 'みー', we: 'うぃー', he: 'ひー', she: 'しー', be: 'びー',
    they: 'ぜい', their: 'ぜあ', there: 'ぜあ', where: 'うぇあ', here: 'ひあ',
    your: 'よあ', our: 'あわ', all: 'おーる', oh: 'おう', so: 'そう', no: 'のう',
    go: 'ごう', know: 'のう', now: 'なう', how: 'はう', say: 'せい', says: 'せず',
    said: 'せっど', eye: 'あい', eyes: 'あいず', heart: 'はーと', world: 'わーるど',
    done: 'だん', some: 'さむ', come: 'かむ', something: 'さむしんぐ',
    live: 'りぶ', give: 'ぎぶ', very: 'べりー', only: 'おんりー', over: 'おうばー',
    again: 'あげん', friend: 'ふれんど', people: 'ぴーぽー', beautiful: 'びゅーてぃふる',
    tonight: 'とぅないと', night: 'ないと', light: 'らいと', right: 'らいと',
    through: 'するー', though: 'ぞう', enough: 'いなふ', because: 'びこーず',
    want: 'わんと', watch: 'わっち', water: 'わーたー', into: 'いんとぅ',
    ever: 'えばー', never: 'ねばー', forever: 'ふぉーえばー', every: 'えぶりー',
};

// Uppercase = phonemic placeholders that later spelling rules must not touch
const MAGIC_E_VOWEL: Record<string, string> = { a: 'EI', i: 'AI', o: 'OU', u: 'YUU', e: 'II' };

/** Rewrites an English word into a phonemic romaji string ("make" -> "meiku"). */
function englishToPhonemicRomaji(word: string): string {
    let s = word;

    // consonant normalisation
    s = s.replace(/([aeiou])gh(?![aeiou])/g, '$1'); // silent gh: night, though
    s = s.replace(/ph/g, 'f').replace(/wh/g, 'w').replace(/ck/g, 'k');
    s = s.replace(/th/g, 's').replace(/qu/g, 'kuw').replace(/q/g, 'k');
    s = s.replace(/ch/g, 'CH'); // protect "ch" from the c -> k/s rules below
    s = s.replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k');
    s = s.replace(/x/g, 'kus').replace(/l/g, 'r').replace(/v/g, 'b');
    s = s.replace(/([^aeiou])\1/g, '$1'); // collapse doubled consonants (keep ee/oo)

    // magic e: "make" -> "mak"+long vowel
    s = s.replace(/([aeiou])([bdfghjkmnprstz])e$/,
        (_m, v: string, c: string) => MAGIC_E_VOWEL[v] + c);

    // vowel digraphs
    s = s.replace(/ee|ea/g, 'ii').replace(/oo/g, 'uu');
    s = s.replace(/ai|ay|ei|ey/g, 'ei').replace(/oa/g, 'ou');
    s = s.replace(/ou|ow/g, 'au').replace(/oi|oy/g, 'oi');
    s = s.replace(/aw|au/g, 'oo').replace(/ue|ui/g, 'uu');
    s = s.replace(/ie$/, 'ai').replace(/ie/g, 'ii');
    s = s.replace(/igh/g, 'ai');

    // y as a vowel: "fly" -> /ai/, "baby" -> /ii/
    s = s.replace(/y$/, /[aeiou]/.test(s.slice(0, -1)) ? 'ii' : 'ai');
    s = s.replace(/y(?![aeiou])/g, 'i');

    // r-coloured vowels: "star" -> "sutaa", "for" -> "foo"
    s = s.replace(/([aeiu])r(?![aeiou])/g, '$1$1').replace(/or(?![aeiou])/g, 'oo');

    // resolve placeholders, then drop any leftover trailing r ("fire" -> "faia")
    s = s.toLowerCase().replace(/([aeiou])r$/, '$1a');

    return s;
}

function consonantUnitAt(s: string, i: number): string {
    const c = s[i];
    const next = s[i + 1];
    if (next && ((next === 'h' && 'sc'.includes(c)) || next === 'y')) return c + next;
    return c;
}

const CV_VARIANTS: Record<string, string> = {
    si: 'shi', ti: 'chi', tu: 'tsu', hu: 'fu', zi: 'ji',
    yi: 'i', wu: 'u',
};

function cvToMorae(consonant: string, vowel: string): string[] {
    const direct = romajiToKanaMap.get(consonant + vowel);
    if (direct) return [direct];
    const variant = CV_VARIANTS[consonant + vowel];
    if (variant) {
        const kana = romajiToKanaMap.get(variant);
        if (kana) return [kana];
    }
    // fallback: consonant+u followed by the plain vowel ("fa" -> ふ あ if needed)
    const cu = romajiToKanaMap.get(consonant + 'u') ||
        romajiToKanaMap.get(CV_VARIANTS[consonant + 'u'] ?? '');
    const tail = VOWEL_KANA[vowel];
    const out: string[] = [];
    if (cu) out.push(cu);
    if (tail) out.push(tail);
    return out.length > 0 ? out : (tail ? [tail] : []);
}

function phonemicRomajiToMorae(s: string): string[] {
    const morae: string[] = [];
    let i = 0;
    while (i < s.length) {
        const c = s[i];
        if (VOWEL_KANA[c]) {
            morae.push(VOWEL_KANA[c]);
            i++;
            continue;
        }
        if (c === 'n' && (!s[i + 1] || !'aiueoy'.includes(s[i + 1]))) {
            morae.push('ん');
            i++;
            continue;
        }
        if (!/[a-z]/.test(c)) { i++; continue; }
        const unit = consonantUnitAt(s, i);
        const after = s[i + unit.length];
        if (after && VOWEL_KANA[after]) {
            morae.push(...cvToMorae(unit, after));
            i += unit.length + 1;
        } else {
            // epenthetic vowel for consonant clusters / final consonants
            const v = (unit === 't' || unit === 'd') ? 'o' : 'u';
            morae.push(...cvToMorae(unit, v));
            i += unit.length;
        }
    }
    return morae;
}

export function englishWordToMorae(word: string): string[] {
    const clean = word.toLowerCase().replace(/[^a-z]/g, '');
    if (!clean) return [];
    const exception = EN_EXCEPTIONS[clean];
    if (exception) return splitKana(exception);
    return phonemicRomajiToMorae(englishToPhonemicRomaji(clean));
}

// ---------------------------------------------------------------------------

/**
 * Main entry: converts a note lyric into singable CV morae.
 * `prevVowel` is the sustained vowel kana of the previous note's last mora;
 * elongation lyrics ("ー", "-") continue it.
 */
export function lyricToMorae(lyric: string, prevVowel: string | null = null): LyricMorae {
    let text = (lyric ?? '').trim();

    // VCV style "a あ" / "* あ": take the body after the last space
    if (text.includes(' ')) {
        const parts = text.split(/\s+/);
        text = parts[parts.length - 1];
    }
    while (text.startsWith('?') || text.startsWith('*')) text = text.substring(1);
    text = katakanaToHiragana(text.trim());

    if (REST_LYRICS.has(text.toLowerCase())) return { morae: [], isRest: true };

    if ([...text].every(c => EXTEND_LYRICS.has(c))) {
        return prevVowel
            ? { morae: [prevVowel], isRest: false }
            : { morae: [], isRest: true };
    }

    // Kana (possibly with suffix decorations): keep only kana characters
    if ([...text].some(isHiraganaChar)) {
        const kanaOnly = [...text].filter(isHiraganaChar).join('');
        const morae = splitKana(kanaOnly, prevVowel).filter(m => kanaSet.has(m) || m === 'ん');
        return { morae, isRest: morae.length === 0 };
    }

    const ascii = text.toLowerCase().replace(/[^a-z]/g, '');
    if (!ascii) return { morae: [], isRest: true };

    // Known English words win over an accidental romaji reading ("you" != よう)
    if (EN_EXCEPTIONS[ascii]) {
        return { morae: splitKana(EN_EXCEPTIONS[ascii]), isRest: false };
    }

    // Short lyrics are UTAU-style romaji morae ("ra", "kyu", "shi", "n").
    // Longer ones ("make", "night") are almost always English words.
    if (ascii.length <= 3) {
        const romajiMorae = parseRomaji(ascii);
        if (romajiMorae) return { morae: romajiMorae, isRest: false };
    }

    // Treat as an English word (plain CV romaji strings survive this unchanged)
    const enMorae = englishWordToMorae(ascii);
    return { morae: enMorae, isRest: enMorae.length === 0 };
}
