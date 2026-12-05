const EXCLUDED_FROM_CAPTURE = 0x11;

function guardedVisibility(window, readAffinity) {
  const protectedWindow = Boolean(readAffinity);
  function verify() {
    if (!protectedWindow) return true;
    let excluded = false;
    try { excluded = readAffinity() === EXCLUDED_FROM_CAPTURE; } catch {}
    if (!excluded && window.isVisible()) window.hide();
    return excluded;
  }

  return {
    enable() {
      if (protectedWindow) window.setContentProtection(true);
    },
    verify,
    show() {
      if (!verify()) return false;
      window.showInactive();
      return true;
    },
  };
}

function windowsAffinityReader(window) {
  const { release } = require('node:os');
  const build = Number(release().split('.')[2]);
  if (!(build >= 19041)) throw new Error('Capture exclusion needs Windows 10 version 2004 or newer.');
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const getAffinity = user32.func('int __stdcall GetWindowDisplayAffinity(void *hwnd, _Out_ uint32_t *mode)');

  return () => {
    const handle = koffi.decode(window.getNativeWindowHandle(), 'void *');
    const mode = [0];
    return getAffinity(handle, mode) ? mode[0] : 0;
  };
}

module.exports = { guardedVisibility, windowsAffinityReader };
