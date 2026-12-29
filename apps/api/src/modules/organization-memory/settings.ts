export const organizationMemoryEnabledKey = "organization_memory_enabled";

export function isOrganizationMemoryEnabled(settings: Record<string, unknown>): boolean {
  return settings[organizationMemoryEnabledKey] === true;
}
