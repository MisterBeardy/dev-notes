// The game's own input, a classic script loaded before anything else of the game's: a capture-phase key listener on
// window. With the key listener script (?keys=1) loaded first it never sees Alt+N; without it, it does.
window.game = { keydowns: [], violations: [] };
window.addEventListener('keydown', (e) => { window.game.keydowns.push(e.code); }, true);
document.addEventListener('securitypolicyviolation', (e) => {
    window.game.violations.push(`${e.violatedDirective} ${e.blockedURI || ''} ${e.sample || ''}`.trim());
});
