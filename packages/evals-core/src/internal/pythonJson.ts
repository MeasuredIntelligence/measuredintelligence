// Python's `json.loads` and `json.dumps`, with their defaults, byte for byte, as verifiers writes and hashes JSON
// (https://docs.python.org/3.11/library/json.html), and `int`'s digit limit on parsing
// (https://docs.python.org/3.11/library/stdtypes.html#int-max-str-digits).
import { Data, Option, Predicate, Schema } from "effect"

export type PyValue =
  | null
  | boolean
  | string
  | PyInt
  | PyFloat
  | ReadonlyArray<PyValue>
  | PyObject

interface PyInt {
  readonly _tag: "int"
  readonly digits: string
}

interface PyFloat {
  readonly _tag: "float"
  readonly value: number
}

interface PyObject {
  readonly _tag: "object"
  readonly entries: ReadonlyMap<string, PyValue>
}

const Py = Data.taggedEnum<PyInt | PyFloat | PyObject>()

const int = (digits: string): PyInt => Py.int({ digits })

const float = (value: number): PyFloat => Py.float({ value })

const isTagged = (value: PyValue): value is PyInt | PyFloat | PyObject => Predicate.isObject(value)

export const fromJson = (value: Schema.Json): PyValue => {
  if (value === null || Predicate.isBoolean(value) || Predicate.isString(value)) return value

  if (Predicate.isNumber(value)) return Number.isInteger(value) ? int(BigInt(value).toString()) : float(value)

  if (Array.isArray(value)) return value.map(fromJson)

  return Py.object({
    entries: new Map(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, fromJson(v)]))
  })
}

export const truthy = (value: Schema.Json): boolean => {
  if (value == null || value === false || value === 0 || value === "") return false

  if (Array.isArray(value)) return value.length > 0

  if (Predicate.isObject(value)) return Object.keys(value).length > 0

  return true
}

const MAX_INT_DIGITS = 4300

class Invalid {
  readonly _tag = "Invalid"
}

const isDigit = (c: string) => c !== "" && c >= "0" && c <= "9"

const isHex = (c: string) => /^[0-9a-fA-F]$/.test(c)

const BOM = "\uFEFF"

export const loads = (text: string): Option.Option<PyValue> => {
  if (text.startsWith(BOM)) return Option.none()
  let i = 0

  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i]!)) i++
  }

  const literal = (word: string, value: PyValue): PyValue => {
    if (!text.startsWith(word, i)) throw new Invalid()
    i += word.length

    return value
  }

  const string = (): string => {
    i++
    let out = ""

    for (;;) {
      const c = text[i]

      if (c === undefined) throw new Invalid()

      if (c === "\"") {
        i++

        return out
      }

      if (c.charCodeAt(0) < 0x20) throw new Invalid()

      if (c !== "\\") {
        out += c
        i++
        continue
      }

      const e = text[i + 1]
      i += 2

      switch (e) {
        case "\"":
        case "\\":
        case "/":
          out += e
          break
        case "b":
          out += "\b"
          break
        case "f":
          out += "\f"
          break
        case "n":
          out += "\n"
          break
        case "r":
          out += "\r"
          break
        case "t":
          out += "\t"
          break
        case "u": {
          const hex = text.slice(i, i + 4)

          if (hex.length !== 4 || ![...hex].every(isHex)) throw new Invalid()
          out += String.fromCharCode(parseInt(hex, 16))
          i += 4
          break
        }

        default:
          throw new Invalid()
      }
    }
  }

  const number = (): PyValue => {
    const start = i

    if (text[i] === "-") i++

    if (text[i] === "0") i++
    else if (isDigit(text[i] ?? "") && text[i] !== "0") { while (isDigit(text[i] ?? "")) i++ }
    else throw new Invalid()
    const intEnd = i
    let isFloat = false

    if (text[i] === "." && isDigit(text[i + 1] ?? "")) {
      i++

      while (isDigit(text[i] ?? "")) i++
      isFloat = true
    }

    if ((text[i] === "e" || text[i] === "E")) {
      let j = i + 1

      if (text[j] === "+" || text[j] === "-") j++

      if (isDigit(text[j] ?? "")) {
        while (isDigit(text[j] ?? "")) j++
        i = j
        isFloat = true
      }
    }

    const lexeme = text.slice(start, i)

    if (isFloat) return float(Number(lexeme))
    const digits = text.slice(text[start] === "-" ? start + 1 : start, intEnd)

    if (digits.length > MAX_INT_DIGITS) throw new Invalid()

    return int(BigInt(lexeme).toString())
  }

  const value = (): PyValue => {
    const c = text[i]

    switch (c) {
      case "\"":
        return string()
      case "{": {
        i++
        const entries = new Map<string, PyValue>()
        ws()

        if (text[i] === "}") {
          i++

          return Py.object({ entries })
        }

        for (;;) {
          if (text[i] !== "\"") throw new Invalid()
          const key = string()
          ws()

          if (text[i] !== ":") throw new Invalid()
          i++
          ws()
          entries.set(key, value())
          ws()

          if (text[i] === "}") {
            i++

            return Py.object({ entries })
          }

          if (text[i] !== ",") throw new Invalid()
          i++
          ws()
        }
      }

      case "[": {
        i++
        const items: Array<PyValue> = []
        ws()

        if (text[i] === "]") {
          i++

          return items
        }

        for (;;) {
          items.push(value())
          ws()

          if (text[i] === "]") {
            i++

            return items
          }

          if (text[i] !== ",") throw new Invalid()
          i++
          ws()
        }
      }

      case "n":
        return literal("null", null)
      case "t":
        return literal("true", true)
      case "f":
        return literal("false", false)
      case "N":
        return literal("NaN", float(Number.NaN))
      case "I":
        return literal("Infinity", float(Number.POSITIVE_INFINITY))
      case "-":
        return text[i + 1] === "I" ? literal("-Infinity", float(Number.NEGATIVE_INFINITY)) : number()
      default:
        return number()
    }
  }

  try {
    ws()
    const result = value()
    ws()

    return i === text.length ? Option.some(result) : Option.none()
  } catch (error) {
    if (error instanceof Invalid) return Option.none()
    throw error
  }
}

const floatRepr = (value: number): string => {
  if (Number.isNaN(value)) return "NaN"

  if (value === Number.POSITIVE_INFINITY) return "Infinity"

  if (value === Number.NEGATIVE_INFINITY) return "-Infinity"

  if (value === 0) return Object.is(value, -0) ? "-0.0" : "0.0"
  const sign = value < 0 ? "-" : ""
  // `toExponential()` with no argument gives the shortest digits that round-trip, as Python's repr does
  // (https://tc39.es/ecma262/#sec-number.prototype.toexponential).
  // SAFETY: a finite number's exponential form always has exactly one `e`, so the split has two parts.
  const [mantissa, exponent] = Math.abs(value).toExponential().split("e") as [string, string]
  const digits = mantissa.replace(".", "")
  const point = Number(exponent) + 1

  if (point <= -4 || point > 16) {
    const e = point - 1
    const rest = digits.length > 1 ? `.${digits.slice(1)}` : ""

    return `${sign}${digits[0]}${rest}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`
  }

  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`

  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}.0`

  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
}

const SHORT_ESCAPES = new Map([
  ["\"", "\\\""],
  ["\\", "\\\\"],
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\t", "\\t"],
  ["\b", "\\b"],
  ["\f", "\\f"]
])

const quote = (value: string): string => {
  let out = "\""

  for (let k = 0; k < value.length; k++) {
    const c = value[k]!
    const code = value.charCodeAt(k)
    const short = SHORT_ESCAPES.get(c)

    if (short !== undefined) out += short
    else if (code < 0x20 || code > 0x7e) out += `\\u${code.toString(16).padStart(4, "0")}`
    else out += c
  }

  return `${out}"`
}

const compareCodePoints = (a: string, b: string): number => {
  let i = 0
  let j = 0

  while (i < a.length && j < b.length) {
    const x = a.codePointAt(i)!
    const y = b.codePointAt(j)!

    if (x !== y) return x - y
    i += x > 0xffff ? 2 : 1
    j += y > 0xffff ? 2 : 1
  }

  return (a.length - i) - (b.length - j)
}

export interface Separators {
  readonly item: string
  readonly key: string
}

const DEFAULT_SEPARATORS: Separators = { item: ", ", key: ": " }

export const COMPACT_SEPARATORS: Separators = { item: ",", key: ":" }

const encode = (value: PyValue, separators: Separators, sortKeys: boolean): string => {
  if (value === null) return "null"

  if (value === true) return "true"

  if (value === false) return "false"

  if (Predicate.isString(value)) return quote(value)

  if (Array.isArray(value)) {
    return `[${value.map((item) => encode(item, separators, sortKeys)).join(separators.item)}]`
  }

  if (!isTagged(value)) throw new TypeError("not a Python JSON value")

  return Py.$match(value, {
    int: ({ digits }) => digits,
    float: (py) => floatRepr(py.value),
    object: ({ entries }) => {
      const keys = sortKeys ? [...entries.keys()].toSorted(compareCodePoints) : [...entries.keys()]

      const members = keys.map((key) =>
        `${quote(key)}${separators.key}${encode(entries.get(key)!, separators, sortKeys)}`
      )

      return `{${members.join(separators.item)}}`
    }
  })
}

export const dumps = (value: PyValue, separators: Separators = DEFAULT_SEPARATORS): string =>
  encode(value, separators, true)

export const dumpsInOrder = (value: PyValue): string => encode(value, DEFAULT_SEPARATORS, false)
