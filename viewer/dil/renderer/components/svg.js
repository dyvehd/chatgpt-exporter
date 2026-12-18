/** SVG primitives used by generated diagrams. */
import { applyCommon } from '../dom.js';

export const SVG_NS = 'http://www.w3.org/2000/svg';

// Canonical prop name -> SVG attribute. Presentation and geometry only:
// event handlers, links, raw HTML and CSS stay outside this vocabulary.
const ATTRS = {
  viewBox:'viewBox', preserveAspectRatio:'preserveAspectRatio', width:'width', height:'height',
  x:'x', y:'y', x1:'x1', y1:'y1', x2:'x2', y2:'y2', cx:'cx', cy:'cy', r:'r', rx:'rx', ry:'ry',
  d:'d', fill:'fill', fillOpacity:'fill-opacity', fillRule:'fill-rule', stroke:'stroke',
  strokeWidth:'stroke-width', strokeOpacity:'stroke-opacity', strokeLinecap:'stroke-linecap',
  strokeLinejoin:'stroke-linejoin', strokeDasharray:'stroke-dasharray', opacity:'opacity',
  transform:'transform', points:'points', id:'id', markerWidth:'markerWidth', markerHeight:'markerHeight',
  refX:'refX', refY:'refY', orient:'orient', markerStart:'marker-start', markerMid:'marker-mid',
  markerEnd:'marker-end', fontSize:'font-size', fontFamily:'font-family', fontWeight:'font-weight',
  textAnchor:'text-anchor', dominantBaseline:'dominant-baseline', alignmentBaseline:'alignment-baseline',
  dx:'dx', dy:'dy'
};

export function applySvgAttributes(node, props) {
  for (const [key, attr] of Object.entries(ATTRS)) {
    const value = props[key] !== undefined ? props[key] : props[attr];
    if (value == null || value === false || typeof value === 'object') node.removeAttribute(attr);
    else node.setAttribute(attr, String(value));
  }
  if (props.onClick) node.style.cursor = 'pointer';
}

function svgElement(tag) {
  return (props) => {
    const node = document.createElementNS(SVG_NS, tag);
    if (tag === 'svg') node.setAttribute('class', 'dil-svg');
    function update(p) {
      applyCommon(node, p);
      applySvgAttributes(node, p);
    }
    update(props);
    return { node, update };
  };
}

export const svgFactories = Object.fromEntries(
  ['svg','g','defs','marker','path','rect','circle','ellipse','line','polyline','polygon','text'].map(tag => [tag, svgElement(tag)])
);
