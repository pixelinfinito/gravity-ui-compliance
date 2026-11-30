declare module 'picomatch' {
  interface PicomatchOptions {
    dot?: boolean;
    nocase?: boolean;
    bash?: boolean;
    strictSlashes?: boolean;
    nonegate?: boolean;
  }
  type Matcher = (input: string) => boolean;
  export default function picomatch(
    glob: string | string[],
    options?: PicomatchOptions,
  ): Matcher;
}
