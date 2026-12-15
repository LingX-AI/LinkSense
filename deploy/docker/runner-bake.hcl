variable "ARCHITECTURE" {
  default = "amd64"
}

variable "BASELINE_NODE_IMAGE" {
  default = null
}

variable "BASELINE_WORKER_IMAGE" {
  default = null
}

variable "LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY" {
  default = ""
}

variable "LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN" {
  default = ""
}

variable "SOURCE_URL" {
  default = ""
}

variable "SOURCE_REVISION" {
  default = ""
}

variable "RELEASE_VERSION" {
  default = ""
}

variable "RELEASE_LICENSE" {
  default = "CPAL-1.0"
}

group "default" {
  targets = ["runner", "worker"]
}

target "runner-common" {
  context    = "."
  dockerfile = "deploy/docker/Dockerfile.runner"
  platforms  = ["linux/${ARCHITECTURE}"]
  args = {
    BASELINE_NODE_IMAGE   = BASELINE_NODE_IMAGE
    BASELINE_WORKER_IMAGE = BASELINE_WORKER_IMAGE
  }
  labels = {
    "org.opencontainers.image.source"   = SOURCE_URL
    "org.opencontainers.image.revision" = SOURCE_REVISION
    "org.opencontainers.image.version"  = RELEASE_VERSION
    "org.opencontainers.image.licenses" = RELEASE_LICENSE
  }
}

target "runner" {
  inherits   = ["runner-common"]
  target     = "controller"
  args = {
    LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY = LINKSENSE_AGENT_RUNTIME_PUBLIC_KEY
    LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN = LINKSENSE_AGENT_PACKAGE_CDN_DOMAIN
  }
  cache-from = ["type=gha,scope=runner-${ARCHITECTURE}"]
  cache-to   = ["type=gha,mode=min,scope=runner-${ARCHITECTURE},timeout=2m,ignore-error=true"]
}

target "worker" {
  inherits   = ["runner-common"]
  target     = "worker"
  cache-from = ["type=gha,scope=worker-${ARCHITECTURE}"]
  cache-to   = ["type=gha,mode=min,scope=worker-${ARCHITECTURE},timeout=2m,ignore-error=true"]
}
