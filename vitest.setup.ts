import { BigDecimal } from "effect"
import { expect } from "vitest"

expect.addEqualityTesters([
  (a, b) => BigDecimal.isBigDecimal(a) && BigDecimal.isBigDecimal(b) ? BigDecimal.equals(a, b) : undefined
])
