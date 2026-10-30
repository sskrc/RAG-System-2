/*
 * Lets the Scratch editor load only the extensions it ships (editor.html).
 *
 * A project file can name an extension by URL (`extensionURLs`, and an
 * extension id that is itself a URL). scratch-vm's `loadExtensionURL` answers
 * any id that is not one of its built-in ones by starting a Worker on this
 * origin (extension-worker.js) that imports the script at that URL. The
 * editor runs on the app's origin with no Content-Security-Policy
 * (setup/container/80-caddy.sh leaves /libs/scratch/* out of the app's), so
 * opening a project would have run a script chosen by whoever wrote the file
 * in the opener's session. A project that needs such an extension now fails
 * to load, with the editor's own load error.
 *
 * The ids are scratch-vm's built-in extension table
 * (src/extension-support/extension-manager.js); a vendored bundle that adds
 * one needs it added here (the README says so).
 *
 * A plain script so a test can run it (src/__tests__/scratchExtensionGate.test.ts).
 */
(function (root) {
    'use strict';

    var BUILTIN = [
        'coreExample',
        'pen',
        'wedo2',
        'music',
        'microbit',
        'text2speech',
        'translate',
        'videoSensing',
        'ev3',
        'makeymakey',
        'boost',
        'gdxfor',
        'faceSensing',
    ];

    /** Whether `id` names an extension the editor ships. */
    var isBuiltinExtension = function (id) {
        return typeof id === 'string' && BUILTIN.indexOf(id) >= 0;
    };

    /**
     * Makes `vm.extensionManager.loadExtensionURL` refuse everything but the
     * built-in ones (once, whoever asks). Returns the manager.
     */
    root.gateScratchExtensions = function (vm) {
        var manager = vm.extensionManager;
        if (manager.scratchGated) return manager;
        manager.scratchGated = true;
        var load = manager.loadExtensionURL;
        manager.loadExtensionURL = function (id) {
            if (!isBuiltinExtension(id)) {
                return Promise.reject(new Error('This project uses an extension from outside the editor, which is not loaded.'));
            }
            return load.apply(this, arguments);
        };
        return manager;
    };
    root.isScratchBuiltinExtension = isBuiltinExtension;
})(window);
