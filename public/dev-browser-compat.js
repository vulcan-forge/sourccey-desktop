// Brave/wallet integrations can inject this failing assignment into an inline
// script. Keep that known external error out of Next's development overlay.
// Do not create or change window.ethereum, or intercept application failures.
(() => {
    window.addEventListener('error', (event) => {
        if (!/^(?:Uncaught )?(?:TypeError: )?undefined is not an object \(evaluating 'window\.ethereum\.selectedAddress = undefined'\)$/.test(event.message)) return;

        const stack = event.error?.stack || '';
        if (/\/_next\/|webpack-internal:|turbopack:|\/src\//.test(stack)) return;

        let source;
        try {
            source = new URL(event.filename);
        } catch {
            return;
        }
        const extension = ['chrome-extension:', 'moz-extension:'].includes(source.protocol);
        const injectedInline = event.lineno === 1 && source.origin === window.location.origin && source.pathname === window.location.pathname;
        if (!extension && !injectedInline) return;

        event.preventDefault();
        event.stopImmediatePropagation();
        console.debug('[Sourccey] Ignored injected wallet assignment:', event.error || event.message);
    }, true);
})();
