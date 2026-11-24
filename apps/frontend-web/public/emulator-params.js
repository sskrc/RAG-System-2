/*
 * Reads emulator.html's query: which ROM to load and which core to run it on.
 *
 * Both values are checked here before EmulatorJS sees them, because the
 * library trusts them completely. It builds the core's URL as
 * `<data>/cores/<system>-wasm.data` with no check, and runs the `.js` it finds
 * inside that archive as a script on this origin. emulator.html carries no CSP
 * (it is a separate app, left out of the SPA's policy), so a `system` of
 * `../../<path>#` used to run a script out of any ZIP a user could put on the
 * server, in the session of whoever opened the link
 * (security-review-2026-10-06.md SR-1).
 *
 * So `system` must be one of the fixed names below, and `rom` one of the app's
 * own content routes on this origin. Anything else starts nothing.
 *
 * A plain script, loaded before emulator.html's (and v86.html's) inline one,
 * so the check is one function a test can run
 * (src/utils/__tests__/emulatorParams.test.ts).
 */
(function (root) {
    'use strict';

    // EmulatorJS system names and core names the app may still be linked
    // with, mapped to the value EJS_core gets.
    var SYSTEM_ALIASES = {
        mame2003_plus: 'mame',
        mame2003: 'mame',
        fbneo: 'arcade',
        fbalpha2012_cps1: 'arcade',
        fbalpha2012_cps2: 'arcade',
        nes: 'fceumm',
        snes: 'snes9x',
        gb: 'gambatte',
        gbc: 'gambatte',
        gba: 'mgba',
        n64: 'mupen64plus_next',
        segaMD: 'genesis_plus_gx',
        segaMS: 'smsplus',
        segaGG: 'smsplus',
        ws: 'mednafen_wswan',
        wsc: 'mednafen_wswan',
        ngp: 'mednafen_ngp',
        ngpc: 'mednafen_ngp',
        psx: 'pcsx_rearmed',
    };

    // Every value EJS_core may take: the cores the app opens a ROM with
    // (ROM_SYSTEMS in fileUtils.ts and the server's rom-detect), plus the two
    // arcade systems the aliases above lead to.
    var CORES = [
        'fceumm',
        'snes9x',
        'gambatte',
        'mgba',
        'mupen64plus_next',
        'genesis_plus_gx',
        'smsplus',
        'mednafen_wswan',
        'mednafen_ngp',
        'pcsx_rearmed',
        'mame',
        'arcade',
    ];

    // Arcade cores picked by name rather than left to EmulatorJS's default.
    var CORE_OVERRIDES = ['mame2003_plus', 'mame2003', 'fbneo', 'fbalpha2012_cps1', 'fbalpha2012_cps2'];

    // The app's content routes: a file by uuid, and a share link's content.
    var ROM_PATH_PREFIXES = ['/api/fs/files/', '/api/v1/public/shares/'];

    var hasOwn = function (object, key) {
        return Object.prototype.hasOwnProperty.call(object, key);
    };

    /** `{ system, coreOverride }` for a known name, otherwise null. */
    var resolveSystem = function (requested) {
        if (typeof requested !== 'string' || !requested) return null;
        var system = hasOwn(SYSTEM_ALIASES, requested) ? SYSTEM_ALIASES[requested] : requested;
        if (CORES.indexOf(system) < 0) return null;
        return {
            system: system,
            coreOverride: CORE_OVERRIDES.indexOf(requested) >= 0 ? requested : null,
        };
    };

    /**
     * The ROM's path and query on `origin`, or null when `rom` is not one of
     * the content routes there. The URL parser resolves `..` (also written as
     * `%2e%2e`) before the prefix is checked, and the result is what
     * EmulatorJS gets, so it cannot climb out afterwards.
     */
    var resolveRomUrl = function (rom, origin) {
        if (typeof rom !== 'string' || !rom) return null;
        var url;
        try {
            url = new URL(rom, origin);
        } catch (err) {
            return null;
        }
        if (url.origin !== origin) return null;
        var allowed = ROM_PATH_PREFIXES.some(function (prefix) {
            return url.pathname.indexOf(prefix) === 0;
        });
        return allowed ? url.pathname + url.search : null;
    };

    /**
     * `{ romUrl, system, coreOverride }` from emulator.html's query, or null
     * when either value is missing or not allowed.
     */
    /**
     * The same check for v86.html's `url`: a disk image is one of the app's
     * content routes on this origin, or v86 boots nothing. A link to the app's
     * own v86.html naming another server's image booted that image under the
     * app's name (github-issues-2-13-2026-11-24.md A8).
     */
    root.resolveContentUrl = resolveRomUrl;

    root.resolveEmulatorParams = function (search, origin) {
        var params = new URLSearchParams(search);
        var romUrl = resolveRomUrl(params.get('rom'), origin);
        var resolved = resolveSystem(params.get('system'));
        if (!romUrl || !resolved) return null;
        return { romUrl: romUrl, system: resolved.system, coreOverride: resolved.coreOverride };
    };
})(window);
