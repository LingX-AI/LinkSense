variable "ARCHITECTURE" {
  default = "amd64"
}

variable "BASELINE_ID" {
  default = "local"
}

variable "BASELINE_FINGERPRINT" {
  default = ""
}

variable "SOURCE_URL" {
  default = ""
}

variable "SOURCE_REVISION" {
  default = ""
}

group "default" {
  targets = ["runtime-node", "runtime-api", "runtime-worker"]
}

target "runtime" {
  matrix = {
    component = ["node", "api", "worker"]
  }
  name       = "runtime-${component}"
  context    = "."
  dockerfile = "deploy/baselines/Dockerfile.runtime"
  target     = component
  platforms  = ["linux/${ARCHITECTURE}"]
  tags       = ["ghcr.io/lingx-ai/linksense-runtime-${component}:${BASELINE_ID}-${ARCHITECTURE}"]
  cache-from = ["type=gha,scope=hardened-runtime-${component}-${ARCHITECTURE}"]
  cache-to   = ["type=gha,mode=min,scope=hardened-runtime-${component}-${ARCHITECTURE},timeout=2m,ignore-error=true"]
  args = {
    SECURITY_REBUILD_ID = BASELINE_ID
  }
  labels = {
    "org.opencontainers.image.source"   = SOURCE_URL
    "org.opencontainers.image.revision" = SOURCE_REVISION
    "org.opencontainers.image.version"  = BASELINE_ID
    "org.opencontainers.image.licenses" = "CPAL-1.0"
    "com.linksense.baseline.recipe"     = BASELINE_FINGERPRINT
  }
}
