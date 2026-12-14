import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { exposedApi } from '../../src/domain/extension-api';

describe('exposedApi', () => {
  const api = { name: 'test api' };

  it('hands the API to tests and development hosts', () => {
    assert.equal(exposedApi(api, { production: false }), api);
  });

  it('keeps it from other extensions in a production install', () => {
    assert.equal(exposedApi(api, { production: true }), undefined);
  });
});
