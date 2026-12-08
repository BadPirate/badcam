// The partner key pair: EC prime256v1 (secp256r1), the curve Tesla requires.
// The public half is served at the .well-known path; the private half is kept
// sealed. REST commands on a pre-2021 Model X do not need it, newer cars do.
import { createPublicKey, generateKeyPairSync } from "node:crypto"

import { secretBox, type Source } from "./config"

export type StoredKeyPair = { publicKeyPem: string; privateKeySealed: string }

export function generateKeyPair(source: Source): StoredKeyPair {
  const box = secretBox(source)
  if (!box.configured())
    throw new Error(
      "SETTINGS_SECRET_KEY is not set, so the private key cannot be stored.",
    )
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  })
  return {
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKeySealed: box.seal(
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    ),
  }
}

/** True when the text is a PEM EC public key on prime256v1. */
export function isTeslaPublicKey(pem: string): boolean {
  try {
    const key = createPublicKey(pem)
    return (
      key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails?.namedCurve === "prime256v1"
    )
  } catch {
    return false
  }
}
