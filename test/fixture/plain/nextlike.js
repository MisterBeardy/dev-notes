// The one script of the Next-like page (plain-server.js, /next), run under its policy: a nonce on this module script
// and 'strict-dynamic', so whatever it loads is allowed and nothing else is; no frames at all. It loads the widget the
// way the README's client component does, with a dynamic import(), and mounts it. Any violation of the policy is
// kept in window.page.violations.
window.page = { violations: [], ready: false, sandboxes: 0 };
// modern-screenshot reads the browser's default styles in a hidden srcdoc frame (`__SANDBOX__…`) and removes it after
// the picture: counted here, so the spec can show that frame-src 'none' let it be made and the picture still came.
new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeName === 'IFRAME' && String(n.id).startsWith('__SANDBOX__')) window.page.sandboxes++;
}).observe(document.documentElement, { childList: true, subtree: true });
document.addEventListener('securitypolicyviolation', (e) => {
    window.page.violations.push(`${e.violatedDirective} ${e.blockedURI || ''} ${e.sample || ''}`.trim());
});
const { mount } = await import('/widget.js');
window.devNotesApi = mount({ endpoint: '/api/dev-notes', commit: 'next123', headers: { 'X-CSRF': 'tok' } });
window.page.ready = true;
