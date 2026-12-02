type DiagramNode = { id: string; label: string; column?: number };
type DiagramEdge = { source: string; target: string; label?: string };
function escape(value: string) {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff)
      throw new Error('Diagram text contains an invalid XML character.');
  }
  return value.replace(/[&<>"'\t\r\n]/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
      '\t': '&#9;', '\r': '&#13;', '\n': '&#10;' })[character]!);
}
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function buildDrawioDiagram(title: string, nodes: DiagramNode[], edges: DiagramEdge[]) {
  if (!title.trim() || nodes.length < 1 || nodes.length > 100 || edges.length > 200)
    throw new Error('Supply a title, 1–100 nodes and up to 200 links.');
  const xmlId = new Map<string, string>();
  const nextRow = new Map<number, number>();
  const cells = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>'];
  for (const node of [...nodes].sort((a, b) => compare(a.id, b.id))) {
    if (!node.id.trim() || xmlId.has(node.id)) throw new Error('Node IDs must be non-empty and unique.');
    const column = node.column ?? 0;
    if (!Number.isInteger(column) || column < 0 || column > 10) throw new Error('Column must be an integer from 0 to 10.');
    const row = nextRow.get(column) ?? 0;
    nextRow.set(column, row + 1);
    const id = 'n' + xmlId.size;
    xmlId.set(node.id, id);
    cells.push(`<mxCell id="${id}" value="${escape(node.label)}" parent="1" vertex="1" style="rounded=1;whiteSpace=wrap;html=0;fillColor=#edf5fc;strokeColor=#426783"><mxGeometry x="${40 + 280 * column}" y="${40 + 90 * row}" width="220" height="60" as="geometry"/></mxCell>`);
  }
  const links = [...edges].sort((a, b) => compare(a.source, b.source) ||
    compare(a.target, b.target) || compare(a.label ?? '', b.label ?? ''));
  for (const [index, edge] of links.entries()) {
    const source = xmlId.get(edge.source), target = xmlId.get(edge.target);
    if (!source || !target) throw new Error('Each link endpoint must identify a supplied node.');
    cells.push(`<mxCell id="e${index}" value="${escape(edge.label ?? '')}" parent="1" edge="1" source="${source}" target="${target}" style="edgeStyle=orthogonalEdgeStyle;endArrow=block;html=0"><mxGeometry relative="1" as="geometry"/></mxCell>`);
  }
  const xml = `<mxfile><diagram id="graph" name="${escape(title)}"><mxGraphModel><root>${cells.join('')}</root></mxGraphModel></diagram></mxfile>`;
  return { format: 'drawio', xml, nodes: nodes.length, edges: edges.length };
}
