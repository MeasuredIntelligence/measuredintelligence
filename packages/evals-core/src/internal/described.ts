import { Formatter, Record, SchemaAST } from "effect"

export const values = (meanings: ReadonlyArray<readonly [label: string, meaning: string]>): string => {
  const width = Math.max(...meanings.map(([label]) => label.length))

  return meanings.map(([label, meaning]) => `  ${label.padEnd(width)}  ${meaning}`).join("\n")
}

export const literals = (meanings: Record<string, string>): Array<readonly [label: string, meaning: string]> =>
  Record.toEntries(meanings).map(([value, meaning]) => [Formatter.format(value), meaning])

export const listed = (set: ReadonlyArray<string>, conjunction: "and" | "or"): string => {
  const each = set.map((literal) => Formatter.format(literal))

  return each.length < 2 ? each.join("") : `${each.slice(0, -1).join(", ")} ${conjunction} ${each.at(-1)}`
}

export const oneOf = (description: string, set: { readonly ast: SchemaAST.AST }): string => {
  const listing = SchemaAST.resolveDescription(set.ast)

  if (listing === undefined) throw new Error(`Described.oneOf: ${SchemaAST.resolveIdentifier(set.ast)} lists no values`)

  return `${description}\n${listing}`
}
