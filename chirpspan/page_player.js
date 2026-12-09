// Runs in the BGA page's own JavaScript world (manifest "world": "MAIN"), because the extension's
// content script can't see the page's variables. Its only job: find out which player this browser is
// (BGA's gameui.player_id and the players list) and leave it on <html data-chirpspan-player="…">
// for content.js, which uses it for the "Only my birds" option. It reads nothing else and sends nothing.
(() => {
  if (window.__chirpspanPlayer) return;
  window.__chirpspanPlayer = true;
  const isWingspan = () =>
    /wingspan/i.test(location.pathname + location.search) || /wingspan/i.test(document.title);
  let tries = 0;
  const timer = setInterval(() => {
    if (++tries > 300) { clearInterval(timer); return; } // give up after ~10 minutes
    if (!isWingspan()) return;
    const g = window.gameui;
    const players = g && g.gamedatas && g.gamedatas.players;
    if (!g || g.player_id == null || !players) return;
    const me = players[g.player_id];
    document.documentElement.dataset.chirpspanPlayer = JSON.stringify({
      id: String(g.player_id),
      name: me ? String(me.name || '') : '',
      spectator: !me
    });
    clearInterval(timer);
  }, 2000);
})();
