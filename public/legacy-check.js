// Kept as an external script so it runs under a strict Content-Security-Policy.
// Older browsers (IE 7-11, legacy Edge, Firefox < 60, Chrome < 61, etc.) cannot
// run the modern encrypted application; show a clear upgrade message instead of
// a blank page or a misleading "enable JavaScript" notice.
// Written in ES3-compatible syntax on purpose.
(function () {
  var ua = navigator.userAgent || '';
  var isIE = ua.indexOf('MSIE ') > -1 || /Trident\/[6-7]\./.test(ua);
  var modern =
    'noModule' in HTMLScriptElement.prototype &&
    typeof window.Promise === 'function' &&
    typeof window.fetch === 'function';
  if (!isIE && modern) return;
  document.write(
    '<body style="margin:0;font-family:Arial,Helvetica,sans-serif;padding:40px 24px;color:#12312c;background:#f4f1ea">' +
      '<div style="max-width:620px;margin:0 auto;background:#fffdf8;border:1px solid #d9d2c3;border-radius:12px;padding:32px">' +
      '<h1 style="margin:0 0 12px;font-size:24px;color:#0d2f2b">Please upgrade your browser</h1>' +
      '<p style="margin:0 0 12px;line-height:1.6">eSociety needs a current browser to keep your society&rsquo;s financial data secure. ' +
      'This version of your browser does not support the encryption and security controls the portal requires.</p>' +
      '<p style="margin:0 0 12px;line-height:1.6"><strong>Supported browsers:</strong> a current version of Google Chrome, Microsoft Edge, Mozilla Firefox or Apple Safari (on Windows, macOS, Android or iOS).</p>' +
      '<p style="margin:0;line-height:1.6">Internet Explorer 7&ndash;11 is not supported. If you are on a managed computer, please contact your society office or IT administrator for help upgrading.</p>' +
      '</div></body>'
  );
  document.close();
})();
