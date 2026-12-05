import assert from 'node:assert/strict';
import test from 'node:test';
import protection from '../desktop/protection.cjs';

const { guardedVisibility } = protection;

function mockWindow() {
  let shown = false;
  const events = [];
  return {
    events,
    isVisible: () => shown,
    setContentProtection: enable => events.push(enable ? 'enable' : 'disable'),
    showInactive() { shown = true; events.push('show'); },
    hide() { shown = false; events.push('hide'); },
  };
}

test('Windows checks the native capture bit before every reveal and never turns it off', () => {
  const window = mockWindow();
  let mode = 0;
  const visibility = guardedVisibility(window, () => { window.events.push('check'); return mode; });
  visibility.enable();
  assert.equal(visibility.show(), false);
  assert.deepEqual(window.events, ['enable', 'check']);

  for (let index = 0; index < 300; index++) {
    mode = 0x11;
    assert.equal(visibility.show(), true);
    assert.deepEqual(window.events.slice(-2), ['check', 'show']);
    window.hide();
    mode = 1;
    assert.equal(visibility.show(), false);
    assert.equal(window.events.at(-1), 'check');
  }
  assert.equal(window.events.filter(event => event === 'show').length, 300);
  assert.equal(window.events.includes('disable'), false);
});

test('protection lost or unreadable hides the existing overlay and prevents a reveal', () => {
  const window = mockWindow();
  let accessible = true;
  const visibility = guardedVisibility(window, () => {
    if (!accessible) throw new Error('Display stack not available');
    return 0x11;
  });
  visibility.enable();
  assert.equal(visibility.show(), true);
  accessible = false;
  assert.equal(visibility.verify(), false);
  assert.equal(window.isVisible(), false);
  assert.equal(visibility.show(), false);
  assert.deepEqual(window.events, ['enable', 'show', 'hide']);
});
