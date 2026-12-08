import { createPrivateKey } from "node:crypto"
import { describe, expect, it } from "vitest"

import { resolveTesla, secretBox } from "./config"
import { generateKeyPair, isTeslaPublicKey } from "./keys"
import { SOURCE } from "./testing"

describe("key pair", () => {
  it("makes a prime256v1 key and seals the private half", () => {
    const pair = generateKeyPair(SOURCE)
    expect(pair.publicKeyPem).toContain("BEGIN PUBLIC KEY")
    expect(isTeslaPublicKey(pair.publicKeyPem)).toBe(true)
    expect(pair.privateKeySealed).toMatch(/^v1:/)
    expect(pair.privateKeySealed).not.toContain("PRIVATE KEY")
    const pem = secretBox(SOURCE).open(pair.privateKeySealed)
    const key = createPrivateKey(pem)
    expect(key.asymmetricKeyDetails?.namedCurve).toBe("prime256v1")
  })

  it("refuses without SETTINGS_SECRET_KEY", () => {
    expect(() => generateKeyPair({})).toThrow(/SETTINGS_SECRET_KEY/)
  })

  it("rejects other keys", () => {
    expect(isTeslaPublicKey("nonsense")).toBe(false)
  })
})

describe("settings merge", () => {
  it("defaults to eu and derives URLs from PUBLIC_URL", () => {
    const t = resolveTesla(
      {
        PUBLIC_URL: "https://badcam.example.com/",
        SETTINGS_SECRET_KEY: SOURCE.SETTINGS_SECRET_KEY,
      },
      {
        clientId: null,
        clientSecretSealed: null,
        region: null,
      },
    )
    expect(t.region).toBe("eu")
    expect(t.domain).toBe("badcam.example.com")
    expect(t.redirectUri).toBe("https://badcam.example.com/api/tesla/callback")
    expect(t.publicKeyUrl).toBe(
      "https://badcam.example.com/.well-known/appspecific/com.tesla.3p.public-key.pem",
    )
    expect(t.configured).toBe(false)
  })

  it("lets the admin override env, with a sealed secret", () => {
    const box = secretBox(SOURCE)
    const t = resolveTesla(SOURCE, {
      clientId: "custom-id",
      clientSecretSealed: box.seal("custom-secret"),
      region: "na",
    })
    expect(t).toMatchObject({
      clientId: "custom-id",
      clientSecret: "custom-secret",
      region: "na",
      secret: "custom",
      configured: true,
    })
    expect(t.baseUrl).toContain(".na.")
  })

  it("reports an unreadable secret instead of throwing", () => {
    const sealed = secretBox(SOURCE).seal("x")
    const t = resolveTesla(
      {
        ...SOURCE,
        SETTINGS_SECRET_KEY: Buffer.alloc(32, 1).toString("base64"),
      },
      { clientId: null, clientSecretSealed: sealed, region: null },
    )
    expect(t.secret).toBe("unreadable")
    expect(t.configured).toBe(false)
  })
})
