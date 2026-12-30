'use strict';
// Pair Home Helper with the TV's own remote-control service (wss://TV:3001)
// so it can see which app is in front, and save the key as state/ssap-key.json.
// The TV shows an "Allow" prompt; accept it with the remote. Writes
// pair-status.json into the shared folder (see shared.js) so the settings app
// can follow; the key itself stays private in the app's state folder.
var fs = require('fs'),
  os = require('os');
// Same full manifest as screen-watch.js and app-inventory.js: webOS 3.x keeps
// only the LAST registered permission set per key.
var PERMISSIONS = [
  'READ_APP_STATUS',
  'READ_RUNNING_APPS',
  'READ_POWER_STATE',
  'CONTROL_POWER',
  'READ_INSTALLED_APPS',
  'READ_INPUT_DEVICE_LIST'
];
// Write a staging file, then rename it into place straight away. The group
// and mode are only adjusted afterwards, each as a best effort: on some
// firmware (a 2022 TV, 04.60.92) the process stalled right after writing the
// staging file, so the key never became ssap-key.json. The end result on
// firmware where every step works is the same as before.
function atomic(path, text, mode, gid) {
  var staging = path + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(staging, text, { mode: mode });
    fs.renameSync(staging, path);
  } catch (e) {
    try {
      fs.unlinkSync(staging);
    } catch (ignore) {}
    throw e;
  }
  if (gid !== undefined)
    try {
      fs.chownSync(path, -1, gid);
    } catch (ignore) {}
  try {
    fs.chmodSync(path, mode);
  } catch (ignore) {}
}
function addresses() {
  var list = [],
    interfaces = os.networkInterfaces();
  Object.keys(interfaces).forEach(function (name) {
    interfaces[name].forEach(function (a) {
      if (
        !a.internal &&
        (a.family === 'IPv4' || a.family === 4) &&
        a.address.indexOf('169.254.') !== 0
      )
        list.push(a.address);
    });
  });
  return list;
}
module.exports = function (data, done, sharedDirectory) {
  var keyPath = data + '/ssap-key.json',
    gid,
    finished = false,
    socket = null,
    timer;
  function status(state, reason) {
    require('./shared').write('pair-status.json', {
      state: state,
      reason: reason || null,
      time: Date.now()
    }, sharedDirectory);
  }
  function finish(state, reason) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try {
      if (socket) socket.terminate();
    } catch (ignore) {}
    status(state, reason);
    done(state === 'paired' || state === 'already-paired');
  }
  try {
    gid = fs.statSync(data).gid;
    var existing = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    if (existing && typeof existing.key === 'string' && existing.key) {
      finish('already-paired');
      return;
    }
  } catch (ignore) {}
  var hosts = addresses();
  if (!hosts.length) {
    finish('failed', 'no-network');
    return;
  }
  status('waiting');
  // Leave time for someone to find the prompt and press Allow.
  timer = setTimeout(function () {
    finish('failed', 'timeout');
  }, 90000);
  var WebSocket = require('./websocket');
  try {
    socket = new WebSocket('wss://' + hosts[0] + ':3001', {
      rejectUnauthorized: false,
      handshakeTimeout: 5000,
      maxPayload: 65536,
      perMessageDeflate: false
    });
  } catch (e) {
    finish('failed', 'connect');
    return;
  }
  socket.on('error', function () {
    finish('failed', 'connect');
  });
  socket.on('close', function () {
    finish('failed', 'closed');
  });
  socket.on('open', function () {
    socket.send(
      JSON.stringify({
        type: 'register',
        id: 'register',
        payload: {
          forcePairing: false,
          pairingType: 'PROMPT',
          manifest: {
            manifestVersion: 1,
            appVersion: '1.1',
            permissions: PERMISSIONS
          }
        }
      })
    );
  });
  socket.on('message', function (raw) {
    var m;
    try {
      m = JSON.parse(String(raw));
    } catch (e) {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'error') {
      finish('failed', 'rejected');
      return;
    }
    if (m.type !== 'registered') return; // a PROMPT response means: waiting for Allow
    var key = m.payload && m.payload['client-key'];
    if (typeof key !== 'string' || !key || key.length > 4096) {
      finish('failed', 'no-key');
      return;
    }
    try {
      // 0640 in the state directory's group: what state-permissions expects.
      atomic(keyPath, JSON.stringify({ key: key }), 416, gid);
      finish('paired');
    } catch (e) {
      finish('failed', 'write');
    }
  });
};
