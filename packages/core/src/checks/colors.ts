import valueParser from 'postcss-value-parser';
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
]);

export interface DetectedColorLiteral {
  kind: ColorLiteralKind;
  value: string;
}

export function detectForbiddenColorLiterals(
  cssValue: string,
  forbiddenKinds: readonly ColorLiteralKind[],
): DetectedColorLiteral[] {
  if (!cssValue || forbiddenKinds.length === 0) return [];
  const enabled = new Set<ColorLiteralKind>(forbiddenKinds);
  const parsed = valueParser(cssValue);
  const found: DetectedColorLiteral[] = [];

  parsed.walk((node) => {
    if (node.type === 'function') {
      const rawFn = node.value.toLowerCase();
      if (rawFn === 'url') return false;
      const fnName = rawFn as ColorLiteralKind;
      if (COLOR_FN_KINDS.has(fnName) && enabled.has(fnName)) {
        found.push({
          kind: fnName,
          value: valueParser.stringify(node),
        });
        return false;
      }
    } else if (node.type === 'word') {
      if (enabled.has('hex') && HEX_COLOR_RE.test(node.value)) {
        found.push({ kind: 'hex', value: node.value });
      } else if (enabled.has('named') && CSS_NAMED_COLORS.has(node.value.toLowerCase())) {
        found.push({ kind: 'named', value: node.value });
      }
    }
    return undefined;
  });

  return found;
}

export function extractVarReferences(cssValue: string): string[] {
  if (!cssValue || !cssValue.includes('var(')) return [];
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
