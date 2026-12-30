'use strict';
// Pairing saves the key as ssap-key.json (0640) and leaves no staging file.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const EventEmitter = require('node:events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-'));
const ws = require.resolve('../app/websocket');
class FakeSocket extends EventEmitter {
  constructor() {
    super();
    setTimeout(() => {
      this.emit('open');
      setTimeout(() => this.emit('message', JSON.stringify({ type: 'registered', payload: { 'client-key': 'abc123' } })), 5);
    }, 5);
  }
  send() {}
  terminate() {}
}
require.cache[ws] = { id: ws, filename: ws, loaded: true, exports: FakeSocket };
const shared = require.resolve('../app/shared');
require.cache[shared] = { id: shared, filename: shared, loaded: true, exports: { write() {} } };

require('../app/pair')(dir, (ok) => {
  assert.equal(ok, true);
  assert.deepEqual(fs.readdirSync(dir), ['ssap-key.json'], 'no staging file left');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'ssap-key.json'), 'utf8')), { key: 'abc123' });
  assert.equal(fs.statSync(path.join(dir, 'ssap-key.json')).mode & 0o777, 0o640);
  assert.equal(fs.statSync(path.join(dir, 'ssap-key.json')).gid, fs.statSync(dir).gid, 'in the state folder group');
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('ok pair save');
}, dir);
