import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldHoldWakeLock,
  classifyWakeLockError,
  resolveWakeLockStatus,
} from './wakeLockManager';

test('shouldHoldWakeLock is true when enabled AND timer is SCHEDULED_WAITING, RUNNING, or RINGING', () => {
  assert.equal(shouldHoldWakeLock(false, 'SCHEDULED_WAITING'), false);
  assert.equal(shouldHoldWakeLock(false, 'RUNNING'), false);
  assert.equal(shouldHoldWakeLock(false, 'RINGING'), false);
  assert.equal(shouldHoldWakeLock(true, 'IDLE'), false);
  assert.equal(shouldHoldWakeLock(true, 'PAUSED'), false);
  assert.equal(shouldHoldWakeLock(true, 'SCHEDULED_WAITING'), true);
  assert.equal(shouldHoldWakeLock(true, 'RUNNING'), true);
  assert.equal(shouldHoldWakeLock(true, 'RINGING'), true);
});

test('classifyWakeLockError distinguishes iframe permissions-policy block from other errors', () => {
  const policyErr = new DOMException(
    'Access to Screen Wake Lock features is disallowed by permissions policy',
    'NotAllowedError'
  );
  const res1 = classifyWakeLockError(policyErr, true);
  assert.equal(res1.state, 'blocked-iframe');

  const genericErr = new DOMException('Wake Lock permission request denied', 'NotAllowedError');
  const res2 = classifyWakeLockError(genericErr, false);
  assert.equal(res2.state, 'blocked-error');
  assert.match(res2.message, /NotAllowedError/);
});

test('resolveWakeLockStatus truthfully reports live sentinel states without faking active status', () => {
  const standby = resolveWakeLockStatus({
    enabled: true,
    supported: true,
    timerStatus: 'IDLE',
    mainHeld: false,
    pipHeld: false,
    isMainVisible: true,
    isPipOpen: false,
    lastErrorState: null,
    lastErrorMessage: null,
  });
  assert.equal(standby.state, 'standby');

  const activeMain = resolveWakeLockStatus({
    enabled: true,
    supported: true,
    timerStatus: 'RUNNING',
    mainHeld: true,
    pipHeld: false,
    isMainVisible: true,
    isPipOpen: false,
    lastErrorState: null,
    lastErrorMessage: null,
  });
  assert.equal(activeMain.state, 'active-main');

  // When main tab is minimized/hidden but PiP window holds the sentinel, sleep prevention remains genuinely active
  const activePipOnly = resolveWakeLockStatus({
    enabled: true,
    supported: true,
    timerStatus: 'RUNNING',
    mainHeld: false,
    pipHeld: true,
    isMainVisible: false,
    isPipOpen: true,
    lastErrorState: null,
    lastErrorMessage: null,
  });
  assert.equal(activePipOnly.state, 'active-pip');

  // When both main tab is hidden and PiP is closed, truthfully report paused-hidden
  const pausedHidden = resolveWakeLockStatus({
    enabled: true,
    supported: true,
    timerStatus: 'RUNNING',
    mainHeld: false,
    pipHeld: false,
    isMainVisible: false,
    isPipOpen: false,
    lastErrorState: null,
    lastErrorMessage: null,
  });
  assert.equal(pausedHidden.state, 'paused-hidden');

  // When blocked by iframe policy, truthfully report blocked-iframe
  const blocked = resolveWakeLockStatus({
    enabled: true,
    supported: true,
    timerStatus: 'RUNNING',
    mainHeld: false,
    pipHeld: false,
    isMainVisible: true,
    isPipOpen: false,
    lastErrorState: 'blocked-iframe',
    lastErrorMessage: 'blocked by iframe',
  });
  assert.equal(blocked.state, 'blocked-iframe');
});
