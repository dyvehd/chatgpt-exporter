import { createElement } from 'lucide';

// Only artifact pages carry the offline registry. Model input selects a key,
// never SVG markup or attributes other than the numeric dimensions.
const sizes = { xs:12, sm:14, md:16, lg:20, xl:24, '2xl':28, '3xl':36 };
let icons;
export function iconSvg(name, size) {
  icons ??= JSON.parse(document.getElementById('dil-icons').textContent);
  const key = String(name).replace(/[-_]/g,'').toLowerCase();
  const glyph = icons[key === 'dollar' ? 'dollarsign' : key];
  const px = typeof size === 'number' ? size : Object.hasOwn(sizes,size) ? sizes[size] : 16;
  return createElement(Array.isArray(glyph) ? glyph : icons.circlehelp, {width:px,height:px,'aria-hidden':'true'});
}
