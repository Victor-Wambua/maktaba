import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg } from '../src/domain/qr.ts';

describe('QR codes', () => {
  it('builds a square matrix with the three finder patterns', () => {
    const m = qrMatrix('M00042');
    const n = m.length;
    assert.ok(n >= 21 && (n - 17) % 4 === 0, 'valid QR version size');
    const finder = (r0: number, c0: number) => {
      for (let i = 0; i < 7; i++) {
        for (let j = 0; j < 7; j++) {
          const edge = i === 0 || i === 6 || j === 0 || j === 6;
          const core = i >= 2 && i <= 4 && j >= 2 && j <= 4;
          assert.equal(m[r0 + i]?.[c0 + j], edge || core, `finder module ${i},${j}`);
        }
      }
    };
    finder(0, 0);
    finder(0, n - 7);
    finder(n - 7, 0);
  });

  it('is deterministic and differs per payload', () => {
    assert.equal(qrSvg('M00001'), qrSvg('M00001'));
    assert.notEqual(qrSvg('M00001'), qrSvg('M00002'));
  });

  it('renders a self-contained, accessible inline SVG', () => {
    const svg = qrSvg('B000123', 'Barcode B000123');
    assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/);
    assert.match(svg, /role="img"/);
    assert.match(svg, /aria-label="Barcode B000123"/);
    assert.match(svg, /fill="currentColor"/);
    assert.ok(!/<script|href=|http:\/\/(?!www\.w3\.org)/.test(svg));
  });

  it('keeps hostile labels from breaking out of the attribute', () => {
    assert.ok(!qrSvg('x', '"><script>alert(1)</script>').includes('<script'));
  });
});
