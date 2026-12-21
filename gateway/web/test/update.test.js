import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { availableUpdate } from '../js/update.js';

const entry = (fields) => ({ id: 'secretguard', installed: true, update_available: true, version: '1.1.0', ...fields });

describe('availableUpdate', () => {
  it('returns the version that the store offers for this plugin', () => {
    assert.equal(availableUpdate({ plugins: [entry({ id: 'other' }), entry({})] }), '1.1.0');
  });

  it('drops the v of a tag, because the header adds its own', () => {
    assert.equal(availableUpdate({ plugins: [entry({ version: 'v1.1.0' })] }), '1.1.0');
  });

  it('returns null when the store offers no update', () => {
    assert.equal(availableUpdate({ plugins: [entry({ update_available: false })] }), null);
    assert.equal(availableUpdate({ plugins: [entry({ installed: false })] }), null);
    assert.equal(availableUpdate({ plugins: [entry({ id: 'other' })] }), null);
    assert.equal(availableUpdate({ plugins: [entry({ version: '' })] }), null);
  });

  it('returns null when two sources offer an update, as the choice is not clear', () => {
    assert.equal(availableUpdate({ plugins: [entry({}), entry({ version: '1.2.0' })] }), null);
  });

  it('returns null for an answer that is not a store list', () => {
    assert.equal(availableUpdate(null), null);
    assert.equal(availableUpdate({}), null);
    assert.equal(availableUpdate({ plugins: 'none' }), null);
  });
});
