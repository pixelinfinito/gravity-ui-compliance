declare module 'picomatch' {
  export interface PicomatchOptions {
    dot?: boolean;
    nocase?: boolean;
    basename?: boolean;
    bash?: boolean;
    posixSlashes?: boolean;
    ignore?: string | string[];
  }
  export type Matcher = (input: string) => boolean;
  export default function picomatch(
    globs: string | string[],
    options?: PicomatchOptions,
  ): Matcher;
}

declare module '@gravity-ui/eslint-config' {
  import type { Linter } from 'eslint';
  const config: Linter.Config[];
  export default config;
}

declare module '@gravity-ui/eslint-config/react' {
  import type { Linter } from 'eslint';
  const config: Linter.Config[];
  export default config;
}

declare module '@gravity-ui/eslint-config/a11y' {
  import type { Linter } from 'eslint';
  const config: Linter.Config[];
  export default config;
}

declare module '@gravity-ui/stylelint-config' {
  import type { Config } from 'stylelint';
  const config: Config;
  export default config;
}
