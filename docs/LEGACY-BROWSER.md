# Legacy Browser Support — Compatibility & Trade-offs

## Requirement vs. reality

The original brief lists browser compatibility as **Internet Explorer 7+, Firefox 15, Chrome 20** and mobile browsers.

eSociety is built with a modern encrypted, responsive stack — React 19, React Router 7, ES modules, `fetch`, `Promise`, CSS custom properties, `SameSite` cookies and a strict Content-Security-Policy. Those technologies do not exist in IE 7–11 (2006–2013), Firefox 15 (2012) or Chrome 20 (2012). Supporting them would require abandoning React 19 and the security architecture (for example transpiling to ES5, polyfilling `Promise`/`fetch`/`URL`, avoiding CSS variables and modules, installing legacy cookie handling), which directly conflicts with the security, maintainability and performance goals.

**Decision:** support current versions of Chrome, Edge, Firefox and Safari on desktop and mobile, and give users of unsupported browsers a clear, friendly upgrade page instead of a blank screen or a misleading error.

## Support matrix

| Browser | Status | Notes |
| ------- | ------ | ----- |
| Chrome / Edge (Chromium) — current and previous 2 versions | ✅ Supported | Primary desktop browsers. Also installable as a PWA. |
| Firefox — current and ESR | ✅ Supported | |
| Safari — current and previous major (macOS, iOS/iPadOS) | ✅ Supported | PWA "Add to Home Screen" supported on iOS/iPadOS. |
| Chrome on Android, Samsung Internet (current) | ✅ Supported | Responsive mobile UI, installable PWA. |
| IE 11, legacy Edge (EdgeHTML ≤ 18) | ⛔ Upgrade notice | No ES modules / `fetch` / CSS variables. |
| IE 7–10 | ⛔ Upgrade notice | No modern JS engine, no `Promise`/`fetch`, insecure TLS defaults. |
| Firefox 15–59, Chrome 20–60, Safari ≤ 10 | ⛔ Upgrade notice | Missing ES modules / `fetch` / CSS variables; modern security headers and cookie behaviour incomplete. |
| JavaScript disabled | ⛔ `<noscript>` notice | The portal requires JavaScript. |

## What is implemented

`public/legacy-check.js` is loaded as a classic external script in `<head>` (so it complies with the strict `script-src 'self'` CSP — no inline script is needed).

1. It runs in ES3-compatible syntax so even IE 7 can parse it.
2. It detects Internet Explorer (`MSIE` or `Trident/6.0`–`7.0`) **and** checks for modern capabilities (`HTMLScriptElement.prototype.noModule`, `Promise`, `fetch`).
3. When the browser is unsupported, it writes a styled, self-contained "Please upgrade your browser" page using `document.write` and stops further rendering (`document.close()`). The message explains that the browser cannot meet the portal's security requirements and lists supported browsers.
4. In supported browsers it exits immediately with no visible effect and no extra DOM.

The styles are inline attributes written by an external script; the CSP allows inline styles (`style-src 'self' 'unsafe-inline'`) while still forbidding inline scripts, `eval` and third-party script origins.

## Migration path if legacy support becomes mandatory

If supporting IE 11 is ever a hard requirement, the pragmatic options are, in increasing cost:

1. **Dual application (recommended if needed):** keep eSociety as-is and provide a separate server-rendered, ES5-compatible thin client for legacy browsers (plain HTML forms + minimal JS) that talks to the same JSON API through a server-side proxy. Security controls stay on the server; legacy browsers only render HTML.
2. **Transpiled legacy bundle:** add `@vitejs/plugin-legacy` for IE 11-targeted bundles plus polyfills. This still does not make IE 7–10 viable (missing `Promise`/`fetch`/CSS variables/CSP-friendly cookie semantics), increases bundle size noticeably and adds ongoing maintenance; it also depends on React 19 dropping IE support.
3. **IE 7–10 specifically cannot be supported safely** without abandoning the modern stack and the encryption/security controls. The upgrade notice is the secure, honest fallback.

Mobile and hybrid support is unaffected: the responsive layout, touch-friendly navigation, PWA manifest/service worker and installable icons cover Android and iOS browsers.
