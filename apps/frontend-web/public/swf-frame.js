/*
 * The .swf preview's frame (swf-frame.html), driven by SwfPreview.tsx.
 *
 * Ruffle used to run in the app's document. Its networking goes through the
 * page's fetch whatever `allowNetworking` says (upstream checks that setting
 * only when navigating), so a movie could call /api/* with the viewer's
 * session and read the answer (SC-1). In this sandboxed page the origin is
 * opaque: the session cookie is not sent and a cross-origin answer cannot be
 * read. The settings below still say what the preview wants.
 *
 * The parent fetches the movie (with the viewer's session, which the frame
 * never has) and posts its bytes; only the page that framed this one, from
 * this server's origin, can hand it a movie, and it takes one.
 *
 * Runs before ruffle.js, which keeps the `config` it finds on the global.
 */
(function () {
  var settings = {
    publicPath: '/libs/ruffle/',
    polyfills: false,
    autoplay: 'on',
    unmuteOverlay: 'visible',
    allowNetworking: 'none',
    openUrlMode: 'deny',
    allowScriptAccess: false,
    showSwfDownload: false,
  };
  window.RufflePlayer = window.RufflePlayer || {};
  window.RufflePlayer.config = settings;

  function tell(message) {
    window.parent.postMessage(message, window.location.origin);
  }

  var taken = false;
  window.addEventListener('message', function (event) {
    if (taken || event.source !== window.parent || event.origin !== window.location.origin) return;
    var data = event.data;
    if (!data || data.type !== 'swf-frame:load' || !(data.swf instanceof ArrayBuffer)) return;
    taken = true;
    if (typeof data.ground === 'string') {
      document.documentElement.style.background = data.ground;
      document.body.style.background = data.ground;
    }
    var ruffle = window.RufflePlayer && window.RufflePlayer.newest && window.RufflePlayer.newest();
    if (!ruffle) {
      tell({ type: 'swf-frame:error', message: 'Ruffle runtime is unavailable' });
      return;
    }
    var player = ruffle.createPlayer();
    player.style.width = '100%';
    player.style.height = '100%';
    document.body.appendChild(player);
    var options = { data: new Uint8Array(data.swf) };
    if (typeof data.name === 'string') options.swfFileName = data.name;
    for (var key in settings) options[key] = settings[key];
    player.ruffle().load(options).then(
      function () { tell({ type: 'swf-frame:loaded' }); },
      function (error) { tell({ type: 'swf-frame:error', message: String((error && error.message) || error) }); }
    );
  });
  window.addEventListener('load', function () {
    tell({ type: 'swf-frame:ready' });
  });
})();
