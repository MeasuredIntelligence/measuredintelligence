import { blake2b } from "@noble/hashes/blake2.js"
import { bytesToHex } from "@noble/hashes/utils.js"

const encoder = new TextEncoder()

export const ofText = (text: string): string => bytesToHex(blake2b(encoder.encode(text), { dkLen: 16 }))

export const ofFields = (fields: ReadonlyArray<string>): string => {
  const digest = blake2b.create({ dkLen: 16 })

  for (const field of fields) {
    const data = encoder.encode(field)
    const length = new Uint8Array(8)
    new DataView(length.buffer).setBigUint64(0, BigInt(data.length))
    digest.update(length)
    digest.update(data)
  }

  return bytesToHex(digest.digest())
}
