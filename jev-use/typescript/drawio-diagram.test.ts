import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDrawioDiagram } from '../drawio-diagram.js';
import { tools } from '../tool-catalog.js';
import { registerSearchTools } from '../tool-handlers/search.js';
import { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

test('Nexus registers deterministic diagram XML generation', () => {
  const registry = new ToolRegistry<ToolInvocation>(tools);
  registerSearchTools(registry);
  assert.equal(registry.has('nexus_build_diagram'), true);
  const nodes = [{ id: 'b', label: 'End', column: 1 }, { id: 'a', label: 'A & B' }];
  const links = [{ source: 'a', target: 'b' }];
  const result = buildDrawioDiagram('A < B', nodes, links);
  assert.deepEqual(result, buildDrawioDiagram('A < B', [...nodes].reverse(), links));
  assert.match(result.xml, /A &amp; B/);
  assert.match(result.xml, /A &lt; B/);
  assert.throws(() => buildDrawioDiagram('Test', nodes, [{ source: 'missing', target: 'b' }]), /endpoint/);
});

test('draw.io attributes preserve line breaks and reject invalid XML text', () => {
  const nodes = [{ id: 'a', label: 'Start\nFinish' }];
  assert.match(buildDrawioDiagram('Work', nodes, []).xml, /Start&#10;Finish/);
  assert.throws(() => buildDrawioDiagram('Work\u0000', nodes, []), /invalid XML character/);
});
