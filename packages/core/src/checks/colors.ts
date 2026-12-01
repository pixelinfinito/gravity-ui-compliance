import valueParser, { Node as ValueNode } from 'postcss-value-parser';
import type { ColorLiteralKind } from '../policy/index.js';

export const CSS_NAMED_COLORS = new Set<string>([
  'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure',
  'beige', 'bisque', 'black', 'blanchedalmond', 'blue', 'blueviolet', 'brown', 'burlywood',
  'cadetblue', 'chartreuse', 'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan',
  'darkblue', 'darkcyan', 'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki',
  'darkmagenta', 'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon',
  'darkseagreen', 'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet',
  'deeppink', 'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue',
  'firebrick', 'floralwhite', 'forestgreen', 'fuchsia',
  'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow', 'grey',
  'honeydew', 'hotpink',
  'indianred', 'indigo', 'ivory',
  'khaki',
  'lavender', 'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
  'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon',
  'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue', 'lightyellow',
  'lime', 'limegreen', 'linen',
  'magenta', 'maroon', 'mediumaquamarine', 'mediumblue', 'mediumorchid', 'mediumpurple',
  'mediumseagreen', 'mediumslateblue', 'mediumspringgreen', 'mediumturquoise', 'mediumvioletred',
  'midnightblue', 'mintcream', 'mistyrose', 'moccasin',
  'navajowhite', 'navy',
  'oldlace', 'olive', 'olivedrab', 'orange', 'orangered', 'orchid',
  'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred', 'papayawhip', 'peachpuff',
  'peru', 'pink', 'plum', 'powderblue', 'purple',
  'rebeccapurple', 'red', 'rosybrown', 'royalblue',
  'saddlebrown', 'salmon', 'sandybrown', 'seagreen', 'seashell', 'sienna', 'silver', 'skyblue',
  'slateblue', 'slategray', 'slategrey', 'snow', 'springgreen', 'steelblue',
  'tan', 'teal', 'thistle', 'tomato', 'turquoise',
  'violet',
  'wheat', 'white', 'whitesmoke',
  'yellow', 'yellowgreen',
]);

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const COLOR_FN_KINDS = new Set<ColorLiteralKind>([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'hwb',
  'lab',
  'lch',
  'oklab',
  'oklch',
  'color',
]);

/**
 * CSS functions whose arguments can contain color stops / color values regardless of the
 * enclosing property name (e.g. `border-image-source: linear-gradient(red, blue)`).
 */
const COLOR_BEARING_FUNCTIONS = new Set<string>([
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
  'repeating-linear-gradient',
  'repeating-radial-gradient',
  'repeating-conic-gradient',
  'color-mix',
  'light-dark',
  'drop-shadow',
]);

function normalizeCssPropertyName(prop: string): string {
  if (prop.startsWith('--')) return prop.toLowerCase();
  // Insert hyphen only at camelCase boundaries so `COLOR` -> `color` and `backgroundColor` -> `background-color`
  return prop.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

const NON_COLOR_PROPERTIES = new Set<string>([
  'animation',
  'animation-name',
  'font',
  'font-family',
  'grid-area',
  'grid-template',
  'grid-template-areas',
  'grid-column',
  'grid-row',
  'counter-reset',
  'counter-increment',
  'counter-set',
  'content',
  'list-style-type',
  'will-change',
  'transition',
  'transition-property',
  'view-transition-name',
  'container-name',
  'anchor-name',
]);

function propertyAcceptsNamedColor(propertyName?: string): boolean {
  if (!propertyName) return true;
  const norm = normalizeCssPropertyName(propertyName);
  if (NON_COLOR_PROPERTIES.has(norm)) return false;
  if (norm.startsWith('--')) {
    return /(?:color|bg|background|border|outline|fill|stroke|shadow|tint|shade|accent)/.test(norm);
  }
  return (
    norm === 'color' ||
    norm === 'background' ||
    norm === 'background-color' ||
    norm === 'background-image' ||
    norm === 'fill' ||
    norm === 'stroke' ||
    norm === 'outline' ||
    norm === 'outline-color' ||
    norm === 'box-shadow' ||
    norm === 'text-shadow' ||
    norm === 'border' ||
    norm === 'border-top' ||
    norm === 'border-right' ||
    norm === 'border-bottom' ||
    norm === 'border-left' ||
    norm === 'border-inline' ||
    norm === 'border-inline-start' ||
    norm === 'border-inline-end' ||
    norm === 'border-block' ||
    norm === 'border-block-start' ||
    norm === 'border-block-end' ||
    norm.endsWith('-color') ||
    norm === 'column-rule' ||
    norm === 'text-decoration' ||
    norm === 'text-emphasis' ||
    norm === 'filter' ||
    norm === 'backdrop-filter'
  );
}

export interface DetectedColorLiteral {
  kind: ColorLiteralKind;
  value: string;
}

export function detectForbiddenColorLiterals(
  cssValue: string,
  forbiddenKinds: readonly ColorLiteralKind[],
  propertyName?: string,
): DetectedColorLiteral[] {
  if (!cssValue || forbiddenKinds.length === 0) return [];
  const enabled = new Set<ColorLiteralKind>(forbiddenKinds);
  const propAllowsNamed = enabled.has('named') && propertyAcceptsNamedColor(propertyName);
  const parsed = valueParser(cssValue);
  const found: DetectedColorLiteral[] = [];

  function inspectNodes(nodes: ValueNode[], inColorContext: boolean): void {
    for (const node of nodes) {
      if (node.type === 'function') {
        const rawFn = node.value.toLowerCase();
        if (rawFn === 'url') continue;

        if (rawFn === 'var' || rawFn === 'attr' || rawFn === 'env') {
          // The first argument names a custom property / HTML attribute / environment variable
          // (e.g. `attr(red type(<color>))`), not a color: skip it, but inspect the fallback.
          const commaIdx = node.nodes.findIndex((n) => n.type === 'div' && n.value === ',');
          if (commaIdx !== -1) {
            inspectNodes(node.nodes.slice(commaIdx + 1), inColorContext);
          }
          continue;
        }

        const fnName = rawFn as ColorLiteralKind;
        if (COLOR_FN_KINDS.has(fnName) && enabled.has(fnName)) {
          found.push({
            kind: fnName,
            value: valueParser.stringify(node),
          });
          continue;
        }

        const childColorContext = inColorContext || COLOR_BEARING_FUNCTIONS.has(rawFn);
        inspectNodes(node.nodes, childColorContext);
      } else if (node.type === 'word') {
        if (enabled.has('hex') && HEX_COLOR_RE.test(node.value)) {
          found.push({ kind: 'hex', value: node.value });
        } else if (
          enabled.has('named') &&
          inColorContext &&
          CSS_NAMED_COLORS.has(node.value.toLowerCase())
        ) {
          found.push({ kind: 'named', value: node.value });
        }
      }
    }
  }

  inspectNodes(parsed.nodes, propAllowsNamed);
  return found;
}

export function extractVarReferences(cssValue: string): string[] {
  if (!cssValue || !/var\s*\(/i.test(cssValue)) return [];
  const parsed = valueParser(cssValue);
  const vars: string[] = [];

  parsed.walk((node) => {
    if (node.type === 'function' && node.value.toLowerCase() === 'var') {
      const firstWord = node.nodes.find((n) => n.type === 'word');
      if (firstWord && firstWord.value.startsWith('--')) {
        vars.push(firstWord.value);
      }
    }
  });

  return vars;
}

export function suggestColorToken(propertyName?: string): string {
  const prop = (propertyName ?? '').toLowerCase();
  if (prop === 'color' || prop.includes('text')) {
    return 'var(--g-color-text-primary) or another semantic --g-color-text-* token';
  }
  if (prop.includes('border') || prop.includes('outline') || prop.includes('stroke')) {
    return 'var(--g-color-line-generic) or another semantic --g-color-line-* token';
  }
  return 'var(--g-color-base-background) or another semantic --g-color-base-* token';
}
