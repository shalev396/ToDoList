import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { lowerPlot, parseExpr } from './plot.js';

describe('plots', () => {
  it('draws a curve from a formula and refuses a formula it cannot read', () => {
    assert.notEqual(parseExpr('sin(x)'), null);
    assert.equal(parseExpr('alert(1)'), null);
    const shapes = lowerPlot({
      id: 'p',
      expr: 'x^2',
      x: 80,
      y: 100,
      w: 500,
      h: 400,
      color: 'blue',
    });
    assert.ok(shapes.some((shape) => shape.op === 'path'));
    assert.ok(shapes.every((shape) => shape.id.startsWith('p')));
  });

  it('draws a surface and a box without asking the model for a coordinate', () => {
    const surface = lowerPlot({ id: 's', kind: 'surface', expr: 'x*x+y*y', w: 600, h: 500 });
    const prism = lowerPlot({ id: 'b', kind: 'box', w: 400, h: 400 });
    assert.ok(surface.length > 4);
    assert.equal(prism.length, 12);
  });
});
