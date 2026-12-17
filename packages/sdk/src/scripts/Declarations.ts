const uncommented = (declaration: string): string =>
  declaration.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

const matched = (text: string, pattern: RegExp): ReadonlyArray<string> =>
  [...text.matchAll(pattern)].flatMap(([, group]) => group === undefined ? [] : [group])

export const specifiersOf = (declaration: string): ReadonlyArray<string> => [
  ...matched(uncommented(declaration), /(?:\bfrom|\bimport)\s*\(?\s*"([^"]+)"/g),
  ...matched(declaration, /^\/\/\/\s*<reference\s+path="([^"]+)"/gm).map((file) =>
    file.startsWith(".") ? file : `./${file}`
  ),
  ...matched(declaration, /^\/\/\/\s*<reference\s+types="([^"]+)"/gm).map((types) => `@types/${types}`)
]
