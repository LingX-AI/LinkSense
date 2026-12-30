import { hash } from "node:crypto"

// Keep public example fingerprints available in runtime images without shipping env files.
const exampleCredentials = new Set([
  // .env.example
  "1c348874a838f2a82cc4f84fd5cce44faef99cb3bbbf8312a57cc46d09b663bf", // DOCLING_SERVE_API_KEY
  "dae29c44fd3548b7586aa87b64e7caf1945a58522b18a822b1b2ecc64be879f5", // LINKSENSE_CREDENTIAL_MASTER_KEY
  "276b9ea04b04b8c7b42ac8e177962401e8a0c0bbaee33e03bb093a2a8f6de997", // LINKSENSE_JWT_SECRET
  "c7f19cbb2e85404296fcdfaf06f1d77b2ef83e30e32438be532bac48c1dcfc86", // LINKSENSE_KB_ELASTICSEARCH_PASSWORD
  "39b0e1d599c4fa6a563a3701721cc877eac11ed88bda2028b8aa78b99c73224f", // LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET
  "46af1153cfc94de72a9a2a166da9be381a7316ed84a9483f956c2e7e6442ac52", // LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET
  "c8feef00c4ce7e47f7f5cca7c279e8484d56ad816a8f9619c173b386062f58fb", // LINKSENSE_RUNNER_SHARED_SECRET
  "71bb0f2fb3782c90ba2f0a645d9ec4640ffa8211f9198f9b49cc89145bf68aa7", // MINIO_ACCESS_KEY
  "8eead8ef0448d69847acfe6b8dc2ec0acb1f7823576fed8b81d781c692c0ab1f", // MINIO_SECRET_KEY
  "126b08c6778505ebae24c04d15425560b716517ba8756a9a3c67946243e46d94", // POSTGRES_PASSWORD
  "fb75a863f1f6ec0a0e3bb78d7a729ecc8fd2d9dbe1569830c5b1ce39ce2e73ce", // REDIS_PASSWORD
  // deploy/development/env.host.example
  "29362da1b993290b299847e5ba08d9f03e7b6f79174a20379c807615e936fbe0", // LINKSENSE_CREDENTIAL_MASTER_KEY
  "498081b4fdd8666ab0fad232fac527c0249323ad192ce557d0e0983160a1f358", // LINKSENSE_JWT_SECRET
  "989b8a915b119dd2aefa550906f9c56028e03dce2956d19fef02b066fa458902", // LINKSENSE_LOGIN_RATE_LIMIT_HMAC_SECRET
  "cb94224ba3a1861d06d088c6161a3b60c9be91b4cd86518350d423903564d148", // LINKSENSE_PASSWORD_RESET_RATE_LIMIT_HMAC_SECRET
  "6c325d53818413685b9c04710b8d2acfe215a0e423f1c346e06b32414281adff", // LINKSENSE_RUNNER_SHARED_SECRET
])

export function isExampleCredential(value: string | undefined): boolean {
  return !!value && exampleCredentials.has(hash("sha256", value.trim()))
}

export function isExamplePostgresPassword(value: string | undefined): boolean {
  if (!value) return false
  const digest = hash("sha256", value.trim())
  // The host template reuses the product name as its DB password. Allow it as an account ID.
  return exampleCredentials.has(digest) || digest === "503705919f21c88293504739d340f4a8035cc322b5e7cbdfc2cbb27021161a24"
}
