import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { phraseAround } from './phraseAround.ts';

describe('phraseAround', () => {
  it('gives the words before and after the value', () => {
    assert.deepEqual(
      phraseAround((slot) => `Show only ${slot}`),
      ['Show only ', ''],
    );
    assert.deepEqual(
      phraseAround((slot) => `הצגת ${slot} בלבד`),
      ['הצגת ', ' בלבד'],
    );
    assert.deepEqual(
      phraseAround((slot) => `${slot}: Braude`),
      ['', ': Braude'],
    );
  });

  it('gives nothing around the value when the phrase leaves it out', () => {
    assert.deepEqual(
      phraseAround(() => 'Copy'),
      ['', ''],
    );
  });
});
