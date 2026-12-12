import {
  DESKTOP_INSTANCE_DESCRIPTOR_PATH,
  DESKTOP_MINIMUM_VERSION,
  desktopInstanceDescriptorSchema,
} from "@linksense/shared"
import type { FastifyPluginAsync } from "fastify"

import type { AppServices } from "../../services.js"

export const desktopInstanceRoutes: FastifyPluginAsync<{
  services: AppServices
}> = async (app, { services }) => {
  app.get(DESKTOP_INSTANCE_DESCRIPTOR_PATH, async (_request, reply) => {
    const [instanceId, settings] = await Promise.all([
      services.system.getDesktopInstanceId(),
      services.system.getProductSettings(),
    ])
    return reply.header("cache-control", "no-store").send(
      desktopInstanceDescriptorSchema.parse({
        instance_id: instanceId,
        display_name: settings.organization_display_name,
        desktop_login_path: "/desktop/authorize",
        minimum_desktop_version: DESKTOP_MINIMUM_VERSION,
      })
    )
  })
}
