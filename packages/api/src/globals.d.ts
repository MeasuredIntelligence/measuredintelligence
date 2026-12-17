declare class URLSearchParams {
  set(name: string, value: string): void
  get(name: string): string | null
  [Symbol.iterator](): IterableIterator<[string, string]>
}

declare class URL {
  constructor(url: string, base?: string)
  readonly href: string
  readonly origin: string
  readonly protocol: string
  readonly host: string
  readonly hostname: string
  readonly pathname: string
  readonly searchParams: URLSearchParams
  static canParse(url: string, base?: string): boolean
}
