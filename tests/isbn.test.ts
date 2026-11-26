import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  isbn10CheckDigit,
  isbn13CheckDigit,
  isbn10To13,
  isbn13To10,
  parseIsbn,
  stripIsbn,
} from '../src/domain/isbn.ts';

describe('ISBN validation', () => {
  const valid13: [string, string][] = [
    ['9780306406157', 'plain ISBN-13'],
    ['978-0-306-40615-7', 'hyphenated ISBN-13'],
    ['978 0 306 40615 7', 'spaced ISBN-13'],
    ['9780140449136', 'another ISBN-13'],
  ];
  for (const [input, label] of valid13) {
    it(`accepts ${label}`, () => {
      const r = parseIsbn(input);
      assert.ok(r.ok);
      assert.equal(r.isbn13, stripIsbn(input));
      assert.equal(r.form, 13);
    });
  }

  const valid10: [string, string, string][] = [
    ['0306406152', '9780306406157', 'plain ISBN-10'],
    ['0-306-40615-2', '9780306406157', 'hyphenated ISBN-10'],
    ['080442957X', '9780804429573', 'ISBN-10 ending in X'],
    ['080442957x', '9780804429573', 'lower-case x'],
  ];
  for (const [input, as13, label] of valid10) {
    it(`accepts ${label} and converts it to ISBN-13`, () => {
      const r = parseIsbn(input);
      assert.ok(r.ok);
      assert.equal(r.isbn13, as13);
      assert.equal(r.form, 10);
      assert.equal(r.isbn10, stripIsbn(input));
    });
  }

  const invalid: [string, RegExp][] = [
    ['', /Enter an ISBN/],
    ['9780306406158', /check digit/],
    ['0306406153', /check digit/],
    ['978030640615', /10 or 13/],
    ['97803064061570', /10 or 13/],
    ['ABCDEFGHIJ', /10 or 13/],
    ['1234567890123', /978 or 979/],
    ['03064X6152', /10 or 13/],
  ];
  for (const [input, reason] of invalid) {
    it(`rejects "${input}"`, () => {
      const r = parseIsbn(input);
      assert.equal(r.ok, false);
      if (!r.ok) assert.match(r.reason, reason);
    });
  }

  it('accepts a 979-prefixed ISBN-13 and has no ISBN-10 form for it', () => {
    const base = '979109063607';
    const isbn = base + isbn13CheckDigit(base);
    const r = parseIsbn(isbn);
    assert.ok(r.ok);
    assert.equal(r.isbn10, null);
  });

  it('round-trips ISBN-10 to ISBN-13 and back', () => {
    assert.equal(isbn10To13('0306406152'), '9780306406157');
    assert.equal(isbn13To10('9780306406157'), '0306406152');
    assert.equal(isbn13To10('9791090636071'), null);
  });

  it('computes check digits', () => {
    assert.equal(isbn10CheckDigit('080442957'), 'X');
    assert.equal(isbn13CheckDigit('978030640615'), '7');
  });
});
